import { nearestUnit, type BattlefieldView, type CombatRules, type Commander, type UnitView } from '../core/commander';
import { EPS } from '../core/config';
import { dist } from '../core/geometry';
import { matchup } from '../core/matchup';
import type { Operation } from '../core/operations';
import type { TraitId, Traits } from '../core/traits';
import type { Vec } from '../core/types';
import { AIM_SCORE, AIM_PRIORITY, chooseAim, MATCHUP_REACH, PROTECT_RANGE, type AimCandidate } from './aims';

/*
 * 武将は 1 人だけ（#100）。全部隊が同じ判断を使い、部隊の違いは個性だけで出す。
 * 基本の狙いは「敵の本陣を目指す」。個性で、ほかの狙いの候補を足したり、向かい方を変えたりする（docs/decisions/0008）。
 */

/**
 * 狙い「相性の良い敵を攻める」（個性「相性」）：距離から「ずらす幅 × 相性」を引いた見かけの距離が一番近い敵が、
 * 兵種の相性で有利な敵なら、その敵へまっすぐ向かう（有利な敵は近く、不利な敵は遠くに見る。同じなら先に並んでいる敵）。
 * 一番近く見える敵が有利でなければ選べず、本陣へ向かう（途中で道をふさぐ敵とは戦う）。相性を見ない段階と、敵がいないときも選べない
 */
function strikeFavoured(view: BattlefieldView): AimCandidate | undefined {
  const reach = MATCHUP_REACH[view.traits.matchup];
  if (reach <= 0) return undefined;
  let best: UnitView | undefined;
  let bestDistance = Infinity;
  for (const enemy of view.enemies) {
    const distance = dist(view.self.pos, enemy.pos) - reach * matchup(view.self.type, enemy.type);
    if (distance < bestDistance) {
      best = enemy;
      bestDistance = distance;
    }
  }
  if (!best || matchup(view.self.type, best.type) <= 0) return undefined;
  return { aim: 'matchup', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: best.id }, path: [best.pos], reaction: 'advance' } };
}

/** attacker が target に与えるダメージ（毎秒）。正面を向いている前提 */
function damageRate(attacker: UnitView, target: UnitView, rules: CombatRules): number {
  return rules.damagePerSec * rules.advantageMultiplier ** matchup(attacker.type, target.type);
}

/** unit と交戦している（接敵する距離以内の）相手 */
function inContact(unit: UnitView, opponents: readonly UnitView[], rules: CombatRules): UnitView[] {
  return opponents.filter((opponent) => dist(unit.pos, opponent.pos) <= rules.contactDistance + EPS);
}

/**
 * attacker が target を攻撃しているとみなすか。'all' は交戦している相手の全員、'single' は一番近い相手だけ
 * （シミュレーションの 'single' は、最も早く接敵した相手を攻撃する。接敵の順は武将には見えないので、近さで見積もる）
 */
function attacks(attacker: UnitView, target: UnitView, attackerOpponents: readonly UnitView[], rules: CombatRules): boolean {
  if (dist(attacker.pos, target.pos) > rules.contactDistance + EPS) return false;
  return rules.damageMode === 'all' || nearestUnit(attacker.pos, inContact(attacker, attackerOpponents, rules)) === target;
}

/** target が受けるダメージの合計（毎秒）。attackers は target の相手の側の部隊、targetSide は target の側の部隊 */
function incomingDamage(target: UnitView, attackers: readonly UnitView[], targetSide: readonly UnitView[], rules: CombatRules): number {
  let total = 0;
  for (const attacker of attackers) if (attacks(attacker, target, targetSide, rules)) total += damageRate(attacker, target, rules);
  return total;
}

/** 援護で見積もる、交戦中の味方 1 部隊の戦い */
interface Fight {
  ally: UnitView;
  /** 味方の相手の敵（味方から接敵する距離以内の、見えている敵のうち、味方を攻撃している敵） */
  foes: UnitView[];
  /** 味方が倒れるまで（秒） */
  fall: number;
  /** 相手の敵を倒しきるまで（秒）。倒せなければ Infinity */
  win: number;
  /** 敵それぞれが受けているダメージ（毎秒） */
  foeDamage: Map<UnitView, number>;
}

/** 交戦中の味方 ally の戦いを見積もる。見えている相手の敵がいなければ undefined */
function estimateFight(ally: UnitView, view: BattlefieldView): Fight | undefined {
  const rules = view.combat;
  // 自分は交戦していない（交戦中なら援護しない）ので、味方の側は自分を除く味方
  const friends = view.allies;
  // 相手の敵は、味方を攻撃している敵だけ（'single' では、味方に接していても別の味方を攻撃している敵を数えない。#139 のレビュー）
  const foes = inContact(ally, view.enemies, rules).filter((foe) => attacks(foe, ally, friends, rules));
  if (foes.length === 0) return undefined;
  const intoAlly = incomingDamage(ally, foes, friends, rules);
  const foeDamage = new Map(foes.map((foe) => [foe, incomingDamage(foe, friends, view.enemies, rules)] as const));
  const win = Math.max(...foes.map((foe) => foe.strength / foeDamage.get(foe)!));
  return { ally, foes, fall: intoAlly > 0 ? ally.strength / intoAlly : Infinity, win, foeDamage };
}

/** 自分が target へ向かって接敵するまで（秒）。まっすぐ進み、まず進む向きへ回る */
function arrivalTime(view: BattlefieldView, target: UnitView): number {
  const { self, combat } = view;
  const dx = target.pos.x - self.pos.x;
  const dy = target.pos.y - self.pos.y;
  const turn = Math.abs(Math.atan2(Math.sin(Math.atan2(dy, dx) - self.heading), Math.cos(Math.atan2(dy, dx) - self.heading)));
  return Math.max(0, Math.hypot(dx, dy) - combat.contactDistance) / combat.speed + turn / combat.turnSpeed;
}

/** 自分が arrival 秒後に target を攻める側に加わったときの、相手の敵を倒しきるまで（秒） */
function winWithSelf(fight: Fight, view: BattlefieldView, target: UnitView, arrival: number): number {
  const rules = view.combat;
  return Math.max(...fight.foes.map((foe) => {
    const before = fight.foeDamage.get(foe)!;
    if (before * arrival >= foe.strength) return foe.strength / before;
    // 'all' なら、加わった自分は相手の敵の全員を攻撃するとみなす（味方の周りに固まっているため）。'single' なら向かう敵だけ
    const added = rules.damageMode === 'all' || foe === target ? damageRate(view.self, foe, rules) : 0;
    return arrival + (foe.strength - before * arrival) / (before + added);
  }));
}

/**
 * 狙い「交戦中の味方を援護する」（個性「援護」。#138。加勢では劣勢でない味方も助けるので、名前から「劣勢な」を外した）：交戦中の味方それぞれの戦いを、倒れるまでの時間で見積もり、助けに行く味方を選ぶ。
 * - 救援：味方が先に倒れる（抜かれる）見積もりで、自分が倒れる前に着け、自分が加われば味方より先に相手の敵を倒しきれる味方
 * - 加勢：救援に加えて、抜かれない味方にも、戦いが終わる前に着けるなら加わる
 * 助ける味方の順は、救援が要る味方 → 守勢の味方 → 倒れるまでが短い味方 → 近い味方。加勢だけの味方は、救援が要る味方がいないときに近い順。
 * 向かう敵は、味方の相手の敵のうち、味方に一番ダメージを与えている敵（同じなら自分に近い敵）。
 * 敵は見えている敵だけを数える。援護しない段階のとき、自分が交戦中のとき（自分の戦いを離れられないため）、助ける味方がいないときは選べない
 */
function supportAlly(view: BattlefieldView): AimCandidate | undefined {
  const level = view.traits.support;
  if (level === 'none' || view.self.engaged) return undefined;
  type Choice = { fight: Fight; target: UnitView; rescue: boolean; distance: number };
  let best: Choice | undefined;
  const better = (a: Choice, b: Choice): boolean => {
    if (a.rescue !== b.rescue) return a.rescue;
    if (a.rescue) {
      const aDefense = a.fight.ally.operation === 'defense';
      if (aDefense !== (b.fight.ally.operation === 'defense')) return aDefense;
      if (a.fight.fall !== b.fight.fall) return a.fight.fall < b.fight.fall;
    }
    return a.distance < b.distance;
  };
  for (const ally of view.allies) {
    if (!ally.engaged) continue;
    const fight = estimateFight(ally, view);
    if (!fight) continue;
    // 味方に一番ダメージを与えている敵（同じなら自分に近い敵、それも同じなら先に並んでいる敵）
    let target = fight.foes[0];
    for (const foe of fight.foes.slice(1)) {
      const diff = damageRate(foe, ally, view.combat) - damageRate(target, ally, view.combat);
      if (diff > 0 || (diff === 0 && dist(view.self.pos, foe.pos) < dist(view.self.pos, target.pos))) target = foe;
    }
    const arrival = arrivalTime(view, target);
    const losing = fight.fall < fight.win;
    const rescue = losing && arrival < fight.fall && winWithSelf(fight, view, target, arrival) < fight.fall;
    const reinforce = level === 'reinforce' && !losing && arrival < fight.win;
    if (!rescue && !reinforce) continue;
    const choice = { fight, target, rescue, distance: dist(view.self.pos, ally.pos) };
    if (!best || better(choice, best)) best = choice;
  }
  if (!best) return undefined;
  const { target } = best;
  return { aim: 'support', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: target.id }, path: [target.pos], reaction: 'advance' } };
}

/** 押し通す部隊が、ふさがれた道を避けるときに通る経由点の x の候補（戦場の幅を 1 マスずつ区切った中心） */
const PUSH_DETOUR_XS = Array.from({ length: 10 }, (_, i) => i + 0.5);
/**
 * 押し通す部隊が選ぶ経由点の道の、まっすぐの道より長くてよい分（マス）。
 * 大きく回り込むと、敵の本陣に着くのが遅れ、本陣を目指す敵との競争に負ける（#101 の診断で、1.5 マスでは読みのない部隊より勝ちが減った）
 */
const PUSH_DETOUR_MAX_EXTRA = 0.5;
/** 押し通す部隊が、選んだ経由点を通り過ぎたとみなす、経由点の高さとの差 */
const PUSH_DETOUR_REACHED = 0.05;

/**
 * 個性「戦い方」が「押し通す」部隊の、狙い「敵の本陣を目指す」での向かい方：敵の本陣へ向かい、道をふさぐ敵とだけ戦う（反応「通り抜ける」）。
 * 横や後ろの敵には向かわない（本陣へ向かうほうが早いのに、寄り道しないため。#101）。
 * 索敵範囲で見えている敵で、本陣へのまっすぐの道がふさがれていないかを見る（避ける部隊と同じ routeBlocked。#125 までは個性「読み」のある部隊だけ）。
 * - 敵の本陣の周り（中心から反応する距離以内）の敵は、どこから入っても避けられないので、道をふさぐ敵に数えない
 * - まっすぐの道が空いていれば、まっすぐ向かう（選んでいた経由点があっても）
 * - ふさがれていれば、選んでいた経由点が、まだ先にあり、ふさがれていなければ、そのまま進む
 * - そうでなければ、手前のふさぐ敵から順に、その高さで横にずらした経由点を通る道のうち、ふさがれていない一番短い道を探す
 *   （まっすぐの道より PUSH_DETOUR_MAX_EXTRA を超えて長い道は選ばない）。どの敵の高さでも見つからなければ、まっすぐ押し通す
 */
function rushGoal(view: BattlefieldView): AimCandidate['order'] {
  const { self, enemyGoal } = view;
  const direct: AimCandidate['order'] = { intent: { kind: 'goal' }, path: [enemyGoal], reaction: 'pass' };
  const avoidable: BattlefieldView = { ...view, enemies: view.enemies.filter((enemy) => dist(enemy.pos, enemyGoal) > view.reactionRadius) };
  if (!routeBlocked(avoidable, [enemyGoal])) return direct;
  const forward = Math.sign(enemyGoal.y - self.pos.y) || 1;
  const ahead = (point: Vec) => (point.y - self.pos.y) * forward > PUSH_DETOUR_REACHED;
  const detour = (point: Vec): AimCandidate['order'] => ({ intent: { kind: 'move', point }, path: [point, enemyGoal], reaction: 'pass' });
  const current = view.currentIntent;
  if (current?.kind === 'move' && view.currentAim === 'raid' && ahead(current.point) && !routeBlocked(avoidable, [current.point, enemyGoal])) {
    return detour(current.point);
  }
  const blockers = avoidable.enemies
    .filter((enemy) => {
      if (!ahead(enemy.pos)) return false;
      const { distance, t } = segmentDistance(enemy.pos, self.pos, enemyGoal);
      return distance <= view.reactionRadius && t > 0;
    })
    .sort((a, b) => dist(self.pos, a.pos) - dist(self.pos, b.pos));
  const limit = dist(self.pos, enemyGoal) + PUSH_DETOUR_MAX_EXTRA;
  for (const blocker of blockers) {
    let best: { point: Vec; length: number } | undefined;
    for (const x of PUSH_DETOUR_XS) {
      const point = { x, y: blocker.pos.y };
      const length = dist(self.pos, point) + dist(point, enemyGoal);
      if (length > limit || routeBlocked(avoidable, [point, enemyGoal])) continue;
      if (!best || length < best.length - EPS) best = { point, length };
    }
    if (best) return detour(best.point);
  }
  return direct;
}

/** 個性「待ち」の部隊が動き出す、敵との中心間の距離（武将に見えている敵だけを数えるので、索敵範囲がこれより狭ければ、索敵範囲に入ったとき） */
const WAIT_ALERT_DISTANCE = 3;
/** 個性「待ち」の部隊が、きっかけがなくても動き出す開戦からの秒数（待つ部隊どうしでも戦いが始まるように） */
export const WAIT_PATIENCE = 30;

/**
 * 狙い「時機を待つ」（個性「待ち」）：味方の接敵か、敵の接近か、一定の時間がたつまでその場で待つ。
 * きっかけが起きたら選べない。一度ほかの狙いで動き出したら、きっかけ（接敵した味方や近づいた敵）が消えても待ちに戻らない
 */
function waitForCue(view: BattlefieldView): AimCandidate | undefined {
  if (view.traits.waiting !== 'cue') return undefined;
  if (view.currentAim !== undefined && view.currentAim !== 'wait') return undefined;
  const allyContacted = [view.self, ...view.allies].some((ally) => ally.contacted);
  const enemyNear = view.enemies.some((enemy) => dist(view.self.pos, enemy.pos) <= WAIT_ALERT_DISTANCE);
  const waitedEnough = view.time >= WAIT_PATIENCE;
  if (allyContacted || enemyNear || waitedEnough) return undefined;
  return { aim: 'wait', score: AIM_SCORE.base, order: { intent: { kind: 'hold' }, path: [], reaction: 'hold' } };
}

/** 避ける部隊（個性「戦い方」）が進む、戦場の端からの距離 */
const AVOID_LANE_MARGIN = 0.5;
/** 避ける部隊（個性「戦い方」）が回り込み先を選ぶとき、敵を数える進路からの距離 */
const AVOID_THREAT_DISTANCE = 3;
/** 避ける部隊（個性「戦い方」）が回り込み先を変えるのに必要な、敵の数の差 */
const AVOID_SWITCH_MARGIN = 2;
/** 避ける部隊（個性「戦い方」）が曲がり角に着いたとみなす、曲がり角の高さとの差 */
const AVOID_TURN_TOLERANCE = 0.05;
/** 避ける部隊（個性「戦い方」）が「引く」をやめて突っ込む、敵の本陣の中心からの距離 */
const AVOID_PUSH_DISTANCE = 2.5;

/** 避ける部隊が、反対の端へ移るときに横切る高さを探す刻み */
const AVOID_CROSS_STEP = 0.5;
/** 避ける部隊が、移る先の端に着いたとみなす、端の x との差 */
const AVOID_CROSS_REACHED = 0.1;

/** 点 p から線分 a–b までの距離と、線分の上での位置（0 が a、1 が b） */
function segmentDistance(p: Vec, a: Vec, b: Vec): { distance: number; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2 : 0;
  const clamped = Math.min(Math.max(t, 0), 1);
  return { distance: dist(p, { x: a.x + dx * clamped, y: a.y + dy * clamped }), t };
}

/** from から route の地点を順にたどる道から、point が width 以内にあるか。最初の区間では、from より後ろ（t <= 0）は数えない */
function nearRoute(point: Vec, from: Vec, route: readonly Vec[], width: number): boolean {
  let start = from;
  for (const [i, to] of route.entries()) {
    const { distance, t } = segmentDistance(point, start, to);
    if (distance <= width && (i > 0 || t > 0)) return true;
    start = to;
  }
  return false;
}

/**
 * 自分の位置から route の地点を順にたどる道が、詰まりそうか。
 * 索敵範囲で見えている敵のうち、道から反応する距離以内にいる敵がいれば詰まりそうとみなす
 * （そこを通ると敵を見つけて引くことになるため）。最初の区間では、自分より後ろの敵は数えない。
 */
function routeBlocked(view: BattlefieldView, route: readonly Vec[]): boolean {
  const { self, reactionRadius } = view;
  return view.enemies.some((enemy) => nearRoute(enemy.pos, self.pos, route, reactionRadius));
}

/**
 * 反対の端 lanePoint へ移る道。今の高さから自陣の側へ刻みながら、横切って端に着き、端を進む道が
 * 詰まりそうでない高さを探す（下がるほど遠回りになるので、一番高いところを選ぶ）。見つからなければ undefined
 */
function crossingRoute(view: BattlefieldView, lanePoint: Vec): Vec[] | undefined {
  for (let y = Math.min(view.self.pos.y, lanePoint.y); y >= AVOID_CROSS_STEP - EPS; y -= AVOID_CROSS_STEP) {
    const route = [{ x: lanePoint.x, y }, lanePoint];
    if (!routeBlocked(view, route)) return route;
  }
  return undefined;
}

/**
 * 個性「戦い方」が「避ける」部隊の、狙い「敵の本陣を目指す」での向かい方：戦場の端のうち敵の少ない側を進み、横から敵の本陣へ回り込む。
 * 索敵範囲で見えている、通り道の先をふさぐ敵を見て、待ったり反対の端へ移ったりする
 */
function raidAlongEdge(view: BattlefieldView): AimCandidate['order'] {
  const { self, enemyGoal, fieldSize } = view;
  // 本陣の手前（自軍の側）で、端から本陣へ曲がる地点
  const forward = enemyGoal.y > fieldSize / 2 ? 1 : -1;
  const turnY = enemyGoal.y - forward * 1.5;
  // 追い越した敵は数えない（前方の敵だけが進路をふさぐ）
  const ahead = view.enemies.filter((enemy) => (enemy.pos.y - self.pos.y) * forward > 0);
  const lanes = [AVOID_LANE_MARGIN, fieldSize - AVOID_LANE_MARGIN].map((x) => ({
    point: { x, y: turnY },
    threat: ahead.filter((enemy) => Math.abs(enemy.pos.x - x) <= AVOID_THREAT_DISTANCE).length,
  }));
  const nearer = Math.abs(self.pos.x - lanes[0].point.x) <= Math.abs(self.pos.x - lanes[1].point.x) ? lanes[0] : lanes[1];
  // 待っている間（道がふさがれて hold を出したあと）は、いる位置に近い端を、進んでいた端とみなす
  // （hold の指示には端が入っていないので、端を選び直すと、待つつもりが端を変えてしまうため。#82）
  // 個性「待ち」の hold（狙いが「時機を待つ」）は、まだ端を選んでいないので、ここには含めない（#102 のレビュー）
  // 向かっている地点（反対の端へ移る途中に待つときは、hold にも移る先の地点が入っている）
  const intent = view.currentIntent;
  const target = intent?.kind === 'move' || intent?.kind === 'hold' ? intent.point : undefined;
  const current = target
    ? lanes.find((lane) => lane.point.x === target.x)
    : intent?.kind === 'hold' && view.currentAim === 'raid' ? nearer : undefined;
  const other = (lane: (typeof lanes)[number]) => (lane === lanes[0] ? lanes[1] : lanes[0]);
  // 一度選んだ側は、反対側の敵が目立って少なくならない限り変えない（行ったり来たりしないため）
  let lane = current ?? (nearer.threat <= other(nearer).threat ? nearer : other(nearer));
  // 曲がり角の高さまで来たら、本陣へ向かう最後の区間なので端を選び直さない
  const pastTurn = (self.pos.y - turnY) * forward >= -AVOID_TURN_TOLERANCE;
  // 反対の端へ移っている途中（向かう地点が、端の上の、曲がり角でない地点で、まだ端に着いていない）か。
  // 着いたかは端の x で見る（判断の合間に横切る地点を通り過ぎても、着いたとみなせるように）
  const crossing = current !== undefined && target !== undefined &&
    target.y !== current.point.y && Math.abs(self.pos.x - target.x) > AVOID_CROSS_REACHED;
  // 移っている途中は、敵の数で端を変えない（横切り終える前に端が変わると、その場で止まるため）
  if (!(current && pastTurn) && !crossing && lane.threat >= other(lane).threat + AVOID_SWITCH_MARGIN) lane = other(lane);
  const pushing = dist(self.pos, enemyGoal) <= AVOID_PUSH_DISTANCE;
  // 索敵範囲で見えている敵で、今の端への道と、反対の端へ移る道を比べる（#87）。
  // 本陣の近くで突っ込むときと、曲がり角を過ぎて本陣へ向かう最後の区間（ほかに道がない）では使わない
  if (!pushing && !pastTurn) {
    // 移っている途中は、元の端へ戻る道とは比べない（比べると、移る先と元の端の間を行ったり来たりするため）。
    // 横切る道が詰まりそうになったら、慎重さが低い部隊は押し通し（出会った敵は「引く」の反応で避ける）、
    // ほかはその場で待つ（押し通すと、引く向きと横切る向きが引っ張り合い、その場で回りやすいため。#87）
    // 待つときも、移る先の地点を hold に残す（次の判断で、移る先の端を忘れて元の端へ戻らないように）
    if (crossing && target) {
      const route = [target, lane.point];
      if (view.traits.caution !== 'low' && routeBlocked(view, route)) return { intent: { kind: 'hold', point: target }, path: [], reaction: 'retreat' };
      return { intent: { kind: 'move', point: target }, path: [...route, enemyGoal], reaction: 'retreat' };
    }
    if (routeBlocked(view, [lane.point])) {
      const detour = crossingRoute(view, other(lane).point);
      if (!detour) return { intent: { kind: 'hold' }, path: [], reaction: 'retreat' };
      return { intent: { kind: 'move', point: detour[0] }, path: [...detour, enemyGoal], reaction: 'retreat' };
    }
  }
  return { intent: { kind: 'move', point: lane.point }, path: [lane.point, enemyGoal], reaction: pushing ? 'advance' : 'retreat' };
}

/** 守勢の部隊が待つ、自軍の本陣の中心からの距離 */
const POST_DISTANCE = 2;
/** 持ち場の戻り先を丸める単位（同じ指示が小さな誤差で揺れないようにする） */
const POST_ROUNDING = 0.01;

/**
 * 狙い「自軍の本陣を守る」（作戦が「守勢」の部隊が迎え撃ちに出る）：索敵範囲で見えている敵のうち、自分から
 * 個性「迎撃」の段階の距離（PROTECT_RANGE）以内にいる敵の、自分に一番近い敵（同じなら先に並んでいる敵）へ向かう（#135）。
 * 点数は基本の狙いと同じで、優先順が先頭なので、援護・相性・持ち場で待つより先に選ぶ（本陣を取られると負けるため）。
 * 作戦が「攻勢」の部隊と、迎え撃つ敵がいないときは選べない
 */
function interceptIntruder(view: BattlefieldView): AimCandidate | undefined {
  if (view.operation !== 'defense') return undefined;
  const { self } = view;
  const range = PROTECT_RANGE[view.traits.protect];
  const intruder = nearestUnit(self.pos, view.enemies.filter((enemy) => dist(enemy.pos, self.pos) <= range));
  if (!intruder) return undefined;
  return { aim: 'defend', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: intruder.id }, path: [intruder.pos], reaction: 'advance' } };
}

/** 狙い「持ち場を守る」（作戦が「守勢」）での向かい方：自軍の本陣から POST_DISTANCE の地点まで戻り、その場で待つ */
function holdPost(view: BattlefieldView): AimCandidate['order'] {
  const { self, ownGoal } = view;
  const distance = dist(self.pos, ownGoal);
  // 戻り先は丸めてあるので、丸めの誤差の分だけ遠くても着いたとみなす
  if (distance <= POST_DISTANCE + POST_ROUNDING) {
    // 見えている敵がいれば、自分に一番近い敵の方へ、向きだけを先に変えておく（迎え撃ちに出たとき・接敵したときに振り向かずに済む。#135）
    const nearest = nearestUnit(self.pos, view.enemies);
    return { intent: { kind: 'hold', ...(nearest && { face: nearest.id }) }, path: [], reaction: 'hold' };
  }
  // 本陣へ向かう線の上で、本陣から POST_DISTANCE の地点まで戻る
  const round = (value: number) => Math.round(value / POST_ROUNDING) * POST_ROUNDING;
  const ratio = POST_DISTANCE / distance;
  const post = {
    x: round(ownGoal.x + (self.pos.x - ownGoal.x) * ratio),
    y: round(ownGoal.y + (self.pos.y - ownGoal.y) * ratio),
  };
  return { intent: { kind: 'move', point: post }, path: [post], reaction: 'hold' };
}

/**
 * 部隊の基本の狙い。作戦が「守勢」なら「持ち場を守る」、「攻勢」なら「敵の本陣を目指す」
 * （個性「戦い方」が「避ける」なら端から回り込み、「押し通す」ならまっすぐ向かう）
 */
function baseAim(view: BattlefieldView): AimCandidate {
  if (view.operation === 'defense') return { aim: 'post', score: AIM_SCORE.base, order: holdPost(view) };
  return { aim: 'raid', score: AIM_SCORE.base, order: view.traits.stance === 'avoid' ? raidAlongEdge(view) : rushGoal(view) };
}

/**
 * 武将：全部隊が同じ判断を使う。狙いの候補（個性で足すものを含む）に点数を付け、一番高い狙いを選ぶ。
 * 同じ点数なら AIM_PRIORITY の順（守勢の迎え撃ち → 待ち → 援護 → 相性 → 基本の狙い）
 */
const general: Commander = {
  id: 'general',
  name: '武将',
  description: '作戦が攻勢なら敵の本陣を目指し、守勢なら自軍の本陣を守る。部隊の動き方は、部隊の個性で決まる。',
  aims: AIM_PRIORITY,
  decide: (view) => chooseAim([interceptIntruder(view), waitForCue(view), supportAlly(view), strikeFavoured(view), baseAim(view)], AIM_PRIORITY),
};

/** 全部隊に付ける武将の id */
export const GENERAL_ID = general.id;

export const COMMANDERS: Readonly<Record<string, Commander>> = Object.freeze({
  [general.id]: general,
});

/**
 * 個性 id が、この作戦と個性の組み合わせの部隊の動きに効くか（画面の注記に使う）。
 * - 守勢の部隊は、戦い方を使わない（本陣の前にとどまる）
 * - 慎重さは、攻勢で、戦い方が「避ける」部隊だけで効く（敵から引くのは避ける部隊だけ）
 * - 迎撃は、守勢の部隊だけで効く（攻勢の部隊は止めに戻らない）
 */
export function traitInEffect(traits: Traits, operation: Operation, id: TraitId): boolean {
  const defending = operation === 'defense';
  if (id === 'stance') return !defending;
  if (id === 'caution') return !defending && traits.stance === 'avoid';
  if (id === 'protect') return defending;
  return true;
}

/** 盤面の駒に付ける印。動き方の目立つ作戦・個性（守勢・待ち・戦い方）を 1 文字で示す。どれもなければ undefined */
export function traitMark(traits: Traits, operation: Operation): string | undefined {
  if (operation === 'defense') return '陣';
  if (traits.waiting === 'cue') return '待';
  if (traits.stance === 'avoid') return '避';
  return undefined;
}
