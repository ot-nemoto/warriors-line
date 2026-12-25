import { nearestUnit, type BattlefieldView, type CombatRules, type Commander, type UnitView } from '../core/commander';
import { EPS } from '../core/config';
import { dist } from '../core/geometry';
import { matchup } from '../core/matchup';
import { FRONT_ARC_MAX, REAR_ARC_MIN } from '../core/simulation';
import { AMBUSH_FRONT, AMBUSH_OBJECTIVE, AMBUSH_RANGE, DEFAULT_OBJECTIVE, objectivePoint, OBJECTIVES, RESERVE_OBJECTIVE, type Objective, type Operation } from '../core/operations';
import type { TraitId, TraitLevel, Traits } from '../core/traits';
import type { Vec } from '../core/types';
import { AIM_SCORE, AIM_PRIORITY, chooseAim, PROTECT_RANGE, type AimCandidate, type AimId } from './aims';

/*
 * 武将は 1 人だけ（#100）。全部隊が同じ判断を使い、部隊の違いは個性だけで出す。
 * 基本の狙いは、攻勢なら指示「目標」と個性「指示」「索敵時」で決まる狙い（既定は「敵の本陣を目指す」）、守勢なら「持ち場を守る」。個性で、ほかの狙いの候補を足したり、向かい方を変えたりする（docs/decisions/0008）。
 */

/** attacker が target に与えるダメージ（毎秒）。正面を向いている前提 */
function damageRate(attacker: UnitView, target: UnitView, rules: CombatRules): number {
  return rules.damagePerSec * rules.advantageMultiplier ** matchup(attacker.type, target.type);
}

/** unit と交戦している（接敵する距離以内の）相手 */
function inContact(unit: UnitView, opponents: readonly UnitView[], rules: CombatRules): UnitView[] {
  return opponents.filter((opponent) => dist(unit.pos, opponent.pos) <= rules.contactDistance + EPS);
}

/**
 * attacker が target を攻撃しているとみなすか。'split'・'all' は交戦している相手の全員、'single' は一番近い相手だけ
 * （シミュレーションの 'single' は、最も早く接敵した相手を攻撃する。接敵の順は武将には見えないので、近さで見積もる）
 */
function attacks(attacker: UnitView, target: UnitView, attackerOpponents: readonly UnitView[], rules: CombatRules): boolean {
  if (dist(attacker.pos, target.pos) > rules.contactDistance + EPS) return false;
  return rules.damageMode !== 'single' || nearestUnit(attacker.pos, inContact(attacker, attackerOpponents, rules)) === target;
}

/** foes の数の相手と戦う部隊が、与えるダメージをいくつに分けるか。'split' は相手の数で等分し、ほかは分けない（#211） */
function damageShare(foes: number, rules: CombatRules): number {
  return rules.damageMode === 'split' ? Math.max(foes, 1) : 1;
}

/** target が受けるダメージの合計（毎秒）。attackers は target の相手の側の部隊、targetSide は target の側の部隊 */
function incomingDamage(target: UnitView, attackers: readonly UnitView[], targetSide: readonly UnitView[], rules: CombatRules): number {
  let total = 0;
  for (const attacker of attackers) {
    if (!attacks(attacker, target, targetSide, rules)) continue;
    total += damageRate(attacker, target, rules) / damageShare(inContact(attacker, targetSide, rules).length, rules);
  }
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
  return arrivalAt(view, target.pos, view.combat.contactDistance);
}

/** 自分が、地点 point から距離 reach の手前まで着く時間（秒）。今の向きからの旋回の時間＋移動の時間 */
function arrivalAt(view: BattlefieldView, point: Vec, reach: number): number {
  return arrivalFrom(view.self, point, reach, view.combat);
}

/** 部隊 unit が、地点 point から距離 reach の手前まで着く時間（秒）。今の向きからの旋回の時間＋移動の時間 */
function arrivalFrom(unit: UnitView, point: Vec, reach: number, combat: CombatRules): number {
  const dx = point.x - unit.pos.x;
  const dy = point.y - unit.pos.y;
  const turn = Math.abs(Math.atan2(Math.sin(Math.atan2(dy, dx) - unit.heading), Math.cos(Math.atan2(dy, dx) - unit.heading)));
  return Math.max(0, Math.hypot(dx, dy) - reach) / combat.speed + turn / combat.turnSpeed;
}

/**
 * 攻撃を受ける defender から見て、attackerPos から当たったときの角度別ダメージの倍率（#167。シミュレーションの angleMultiplier と同じ区切り）。
 * 武将に見せる盤面では、どちらの軍の向きもそろっているので、盤面の向きのまま比べる。ルールに倍率がなければ 1
 */
function approachMultiplier(defender: UnitView, attackerPos: Vec, rules: CombatRules): number {
  if (!rules.angleDamage) return 1;
  const diff = Math.atan2(attackerPos.y - defender.pos.y, attackerPos.x - defender.pos.x) - defender.heading;
  const angle = Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff)));
  if (angle <= FRONT_ARC_MAX + EPS) return 1;
  if (angle >= REAR_ARC_MIN - EPS) return rules.angleDamage.rear;
  return rules.angleDamage.side;
}

/** 援護で戦いに加わる部隊（自分か、援護に向かっている味方）：着くまで（秒）と、相手の敵それぞれに与えるダメージ（毎秒） */
interface Joiner {
  arrival: number;
  damage: ReadonlyMap<UnitView, number>;
}

/**
 * unit が arrival 秒後に、fight の相手の敵 target へ向かって加わるとみなしたときの Joiner。
 * 'split'・'all' なら、加わった部隊は相手の敵の全員を攻撃するとみなす（味方の周りに固まっているため。'split' では等分する）。'single' なら向かう敵だけ。
 * 'split' では、加わった部隊にも敵の攻撃が分かれて味方が長くもつが、その分は見積もりに入れない（#211）
 * 当たる向きは、今の位置から相手の敵へまっすぐ向かうとみなして、角度別ダメージを掛ける（#174）
 */
function joinerOf(unit: UnitView, fight: Fight, target: UnitView, arrival: number, rules: CombatRules): Joiner {
  const damage = new Map<UnitView, number>();
  for (const foe of fight.foes) {
    if (rules.damageMode === 'single' && foe !== target) continue;
    damage.set(foe, damageRate(unit, foe, rules) * approachMultiplier(foe, unit.pos, rules) / damageShare(fight.foes.length, rules));
  }
  return { arrival, damage };
}

/** fight に joiners が加わったときの、相手の敵を倒しきるまで（秒）。倒せなければ Infinity */
function winWith(fight: Fight, joiners: readonly Joiner[]): number {
  const sorted = [...joiners].sort((a, b) => a.arrival - b.arrival);
  return Math.max(...fight.foes.map((foe) => {
    let rate = fight.foeDamage.get(foe)!;
    let time = 0;
    let left = foe.strength;
    for (const joiner of sorted) {
      // 次の部隊が着く前に倒しきれる
      if (rate > 0 && time + left / rate <= joiner.arrival) return time + left / rate;
      left -= rate * (joiner.arrival - time);
      time = joiner.arrival;
      rate += joiner.damage.get(foe) ?? 0;
    }
    return rate > 0 ? time + left / rate : Infinity;
  }));
}

/**
 * 狙い「味方・本陣を援護する」（個性「援護」。#138・#174・#176。#176 の前の名前は「交戦中の味方を援護する」）：交戦中の味方それぞれの戦いを、倒れるまでの時間で見積もり、助けに行く戦いを選ぶ。
 * 助けに行けるのは、味方が倒れる前と戦いが終わる前に着ける戦いで、味方が負けそうなら、自分が加われば味方より先に敵を倒しきれる戦いだけ
 * （#138 で、見込みのない戦いへ助けに行くほど負ける場面があったため）。
 * すでに援護に向かっている味方（狙いが援護で、向かう敵がその戦いの相手の敵）のうち、自分より早く着く味方は、着く時刻から加わるとみなして見積もりに入れる（#178）。
 * 同じ時刻に判断した味方の新しい指示は見えない（全部隊が同じ時点の様子で判断する）ので、次の判断で選び直す。
 * 助ける戦いは、段階で選ぶ：
 * - 近く：自分が一番早く着ける戦い
 * - 一番危険：自軍の本陣が一番危ない戦い。味方が倒れるまで＋そのあと相手の敵が自軍の本陣まで進む時間が一番短い戦い。
 *   味方が負けそうな戦いを先に選び、なければ近い戦い
 * - 一番効率：自分が加わると、相手の敵を倒しきるまでが一番縮む戦い（相性・当たる向き・着くまでの時間で変わる）
 * 向かう敵は、味方の相手の敵のうち、味方に一番ダメージを与えている敵（同じなら自分に近い敵）。
 * 攻勢の部隊は、自軍の本陣へ向かう敵（timeToOwnGoal）も、本陣に着く前に追いつけるなら、同じ並べ方で比べる（#176）。
 * 目標「すり抜け」の部隊は、味方の戦いを助けに行かず、自軍の本陣へ向かう敵だけを止めに戻る（#212）。
 * 敵は見えている敵だけを数える。自分が交戦中のとき（自分の戦いを離れられないため）と、助けに行ける戦いがないときは選べない
 */
function supportAlly(view: BattlefieldView): AimCandidate | undefined {
  const level = view.traits.support;
  if (view.self.engaged) return undefined;
  const rules = view.combat;
  // point は向かう先（本陣へ向かう敵なら先読みの地点）。finish は、一番効率で縮む時間が同じとき（本陣へ向かう敵どうし）に比べる、倒しきる時刻
  type Choice = { target: UnitView; point: Vec; arrival: number; threat: number; gain: number; finish: number };
  const score = (c: Choice): readonly number[] => {
    if (level === 'danger') return [c.threat, c.arrival];
    if (level === 'efficient') return [-c.gain, c.finish, c.arrival];
    return [c.arrival];
  };
  const better = (a: Choice, b: Choice): boolean => {
    const sa = score(a);
    const sb = score(b);
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sa[i] < sb[i];
    return false;
  };
  let best: Choice | undefined;
  for (const ally of slipsThrough(view) ? [] : view.allies) {
    if (!ally.engaged) continue;
    const fight = estimateFight(ally, view);
    if (!fight) continue;
    // 味方に一番ダメージを与えている敵（同じなら自分に近い敵、それも同じなら先に並んでいる敵）
    // 'split' では、敵の攻撃は接敵中の味方に分かれるので、分けたあとの値で比べる（PR #213 のレビュー）
    const intoAlly = (foe: UnitView) => damageRate(foe, ally, rules) / damageShare(inContact(foe, view.allies, rules).length, rules);
    let target = fight.foes[0];
    for (const foe of fight.foes.slice(1)) {
      const diff = intoAlly(foe) - intoAlly(target);
      if (diff > 0 || (diff === 0 && dist(view.self.pos, foe.pos) < dist(view.self.pos, target.pos))) target = foe;
    }
    const arrival = arrivalTime(view, target);
    // すでに援護に向かっている味方（まだ接敵していない味方。接敵している味方は、敵が受けるダメージにもう入っている）
    const helpers = view.allies
      .filter((other) => other !== ally && other.aim === 'support' && fight.foes.some((foe) => foe.id === other.target))
      .filter((other) => !fight.foes.some((foe) => dist(other.pos, foe.pos) <= rules.contactDistance + EPS))
      .map((other) => {
        const foe = fight.foes.find((f) => f.id === other.target)!;
        return {
          joiner: joinerOf(other, fight, foe, arrivalFrom(other, foe.pos, rules.contactDistance, rules), rules),
          // 自分より早く着くか：自分と同じ敵（自分が向かう敵）まで、自分と同じ見積もり（旋回＋移動）で比べる。
          // 味方が前の判断で決めた敵までの時間と比べると、敵が食い違ったときに、2 部隊が互いを「自分より早い」と数え合う（PR #179 のレビュー）
          earlier: arrivalFrom(other, target.pos, rules.contactDistance, rules) < arrival - EPS,
        };
      });
    // 「その戦いは足りているか」（戦いが終わる前に着けるか・味方が負けそうか・一番危険と一番効率の点数）は、自分より早く着く味方だけで見る。
    // 遅く着く味方まで数えると、同じ時刻に同じ戦いを選んだ部隊どうしが、次の判断で互いを数えて「足りている」とみなし、
    // そろって別の戦いへ移ってはまた戻る、を繰り返した（#178）。早く着く部隊は遅い部隊を数えないので、向かい続ける。同じ時間なら数えない（どちらも向かう）
    const earlier = helpers.filter((h) => h.earlier).map((h) => h.joiner);
    const helped = winWith(fight, earlier);
    if (arrival >= fight.fall || arrival >= helped) continue;
    const losing = fight.fall < helped;
    const self = joinerOf(view.self, fight, target, arrival, rules);
    // 「自分が加われば味方が倒れる前に倒しきれるか」は、遅く着く味方も入れて見る（2 部隊で行けば救える戦いを、早い部隊が先に捨てないように。PR #179 のレビュー）
    if (losing && winWith(fight, [...helpers.map((h) => h.joiner), self]) >= fight.fall) continue;
    const withSelf = winWith(fight, [...earlier, self]);
    // 味方が倒れたあと、相手の敵が自軍の本陣（の円）まで進む時間（一番早く着く敵）。負けそうでなければ危なくない
    // 本陣の円までにするのは、本陣へ向かう敵（timeToOwnGoal）と同じものさしで比べるため（#176）
    const toBase = Math.min(...fight.foes.map((foe) => Math.max(0, dist(foe.pos, view.ownGoal) - (rules.goalRadius ?? 0)) / rules.speed));
    const choice: Choice = { target, point: target.pos, arrival, threat: losing ? fight.fall + toBase : Infinity, gain: helped - withSelf, finish: arrival };
    if (!best || better(choice, best)) best = choice;
  }
  // 自軍の本陣へ向かう敵（#176）：本陣に着く前に追いつけるなら、助けに行ける戦いと同じ並べ方で比べる。
  // 倒れる味方はいないので、一番危険の値は本陣に着くまで。自分が行かなければ誰も倒さないので、一番効率で縮む時間は無限とみなす。
  // すでに援護で向かっている味方が、自分より早く着く敵は、その味方に任せる（何部隊も同じ敵を追わないように。
  // 向かっている味方をすべて避けると、同じ時刻に判断した部隊どうしが、追う敵を毎回入れ替え合うので、早く着くほうが追う）。
  // 自分と味方の着く時間は、同じ見積もり（旋回＋移動）で比べる。違う見積もりだと、同じくらいの距離の 2 部隊が、
  // どちらも相手が早いとみなして任せ合い、誰も追わなくなる（PR #177 のレビュー）。同じ時間なら、どちらも追う
  // 守勢の部隊は、本陣へ向かう敵を個性「迎撃」の距離で迎え撃つ（迎え撃ちに出るタイミングを個性で選ぶ）ので、ここでは数えない
  for (const enemy of view.operation === 'offense' ? view.enemies : []) {
    const toGoal = timeToOwnGoal(view, enemy);
    if (toGoal === undefined) continue;
    // unit が敵に追いつく地点と時刻（先読み）。反応する距離に入った敵は、先読みの地点に先に着けなくても、
    // シミュレーションの側で追って戦うので、敵の今の位置へ向かう
    const catchBy = (unit: UnitView) => leadSearch(view, enemy, toGoal, unit) ??
      (dist(unit.pos, enemy.pos) <= view.reactionRadius + EPS ? { point: enemy.pos, t: arrivalFrom(unit, enemy.pos, rules.contactDistance, rules) } : undefined);
    const lead = catchBy(view.self);
    if (!lead) continue;
    if (view.allies.some((other) => other.aim === 'support' && other.target === enemy.id && (catchBy(other)?.t ?? Infinity) < lead.t - EPS)) continue;
    const meet = enemyAt(enemy, rules.speed, lead.t);
    // 当たる向きは、出会う地点にいる敵へ、自分の今の位置の方から当たるとみなす
    const finish = lead.t + enemy.strength / (damageRate(view.self, enemy, rules) * approachMultiplier({ ...enemy, pos: meet }, view.self.pos, rules));
    const choice: Choice = { target: enemy, point: lead.point, arrival: lead.t, threat: toGoal, gain: Infinity, finish };
    if (!best || better(choice, best)) best = choice;
  }
  if (!best) return undefined;
  const { target, point } = best;
  return { aim: 'support', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: target.id }, path: [point], reaction: 'advance' } };
}

/**
 * 押し通す部隊が、ふさがれた道を避けるときに通る経由点の x の候補（戦場の幅を 1 マスずつ区切った中心）。
 * 盤面の広さ fieldSize から作る（10 マスの盤面を前提にした候補のままだと、15 マスの盤面の右側でよけられない。PR #204 のレビュー）
 */
function pushDetourXs(fieldSize: number): number[] {
  return Array.from({ length: Math.floor(fieldSize) }, (_, i) => i + 0.5);
}
/**
 * 押し通す部隊が選ぶ経由点の道の、まっすぐの道より長くてよい分（マス）。
 * 大きく回り込むと、敵の本陣に着くのが遅れ、本陣を目指す敵との競争に負ける（#101 の診断で、1.5 マスでは読みのない部隊より勝ちが減った）
 */
const PUSH_DETOUR_MAX_EXTRA = 0.5;
/** 押し通す部隊が、選んだ経由点を通り過ぎたとみなす、経由点の高さとの差 */
const PUSH_DETOUR_REACHED = 0.05;

/**
 * 狙い「敵の本陣を目指す」での向かい方（前の個性「戦い方」の「押し通す」。戦い方は #142 で削除し、全部隊がこの向かい方になる）：敵の本陣へ向かい、道をふさぐ敵とだけ戦う（反応「通り抜ける」）。
 * 向かい方は rushTo を参照
 */
function rushGoal(view: BattlefieldView): AimCandidate['order'] {
  return rushTo(view, view.enemyGoal, 'raid');
}

/**
 * 地点 goal（敵の本陣か、指示「目標」の地点）へ向かい、道をふさぐ敵とだけ戦う（反応「通り抜ける」）。goal が敵の本陣でなければ、goal を経由して敵の本陣へ進み続ける。
 * aim は、この向かい方を使う狙いの id（選んでいた経由点を使い続けるかの判定に使う）。
 * 横や後ろの敵には向かわない（本陣へ向かうほうが早いのに、寄り道しないため。#101）。
 * 索敵範囲で見えている敵で、goal へのまっすぐの道がふさがれていないかを見る（#125 までは個性「読み」のある部隊だけ）。
 * - goal の周り（中心から反応する距離以内）の敵は、どこから入っても避けられないので、道をふさぐ敵に数えない
 * - まっすぐの道が空いていれば、まっすぐ向かう（選んでいた経由点があっても）
 * - ふさがれていれば、選んでいた経由点が、まだ先にあり、ふさがれていなければ、そのまま進む
 * - そうでなければ、手前のふさぐ敵から順に、その高さで横にずらした経由点を通る道のうち、ふさがれていない一番短い道を探す
 *   （まっすぐの道より PUSH_DETOUR_MAX_EXTRA を超えて長い道は選ばない）。どの敵の高さでも見つからなければ、まっすぐ押し通す
 */
function rushTo(view: BattlefieldView, goal: Vec, aim: string): AimCandidate['order'] {
  const { self, enemyGoal } = view;
  const toBase = goal.x === enemyGoal.x && goal.y === enemyGoal.y;
  // 目標の地点へ向かうときは、地点に着いたあと、次の判断を待たずに敵の本陣へ進み続ける
  const rest: Vec[] = toBase ? [] : [enemyGoal];
  const direct: AimCandidate['order'] = { intent: toBase ? { kind: 'goal' } : { kind: 'move', point: goal }, path: [goal, ...rest], reaction: 'pass' };
  const avoidable: BattlefieldView = { ...view, enemies: view.enemies.filter((enemy) => dist(enemy.pos, goal) > view.reactionRadius) };
  if (!routeBlocked(avoidable, [goal])) return direct;
  const forward = Math.sign(goal.y - self.pos.y) || 1;
  const ahead = (point: Vec) => (point.y - self.pos.y) * forward > PUSH_DETOUR_REACHED;
  const detour = (point: Vec): AimCandidate['order'] => ({ intent: { kind: 'move', point }, path: [point, goal, ...rest], reaction: 'pass' });
  const current = view.currentIntent;
  if (current?.kind === 'move' && view.currentAim === aim && (current.point.x !== goal.x || current.point.y !== goal.y) &&
    ahead(current.point) && !routeBlocked(avoidable, [current.point, goal])) {
    return detour(current.point);
  }
  const blockers = avoidable.enemies
    .filter((enemy) => {
      if (!ahead(enemy.pos)) return false;
      const { distance, t } = segmentDistance(enemy.pos, self.pos, goal);
      return distance <= view.reactionRadius && t > 0;
    })
    .sort((a, b) => dist(self.pos, a.pos) - dist(self.pos, b.pos));
  const limit = dist(self.pos, goal) + PUSH_DETOUR_MAX_EXTRA;
  for (const blocker of blockers) {
    let best: { point: Vec; length: number } | undefined;
    for (const x of pushDetourXs(view.fieldSize)) {
      const point = { x, y: blocker.pos.y };
      const length = dist(self.pos, point) + dist(point, goal);
      if (length > limit || routeBlocked(avoidable, [point, goal])) continue;
      if (!best || length < best.length - EPS) best = { point, length };
    }
    if (best) return detour(best.point);
  }
  return direct;
}

/** 目標「すり抜け」の部隊か（#212。docs/decisions/0034-slip-through.md） */
function slipsThrough(view: BattlefieldView): boolean {
  return view.operation === 'offense' && view.objective === 'slip';
}

/** すり抜けで、敵の脇を通るときに、接敵する距離に足して空ける幅（マス） */
const SLIP_ENEMY_MARGIN = 0.1;
/** すり抜けで、戦っている味方の脇を通るときに空ける、中心間の距離（マス）。味方どうしが近づける距離（0.6 マス）より少し広くする */
const SLIP_ALLY_CLEARANCE = 0.7;
/** すり抜けで、道のそばの 1 部隊につき、道の長さに足す値（マス）。1 部隊を避けるために、ここまでは遠回りする */
const SLIP_BLOCK_COST = 3;
/** すり抜けで、道を変えるのに求める差（マス）。判断のたびに道が揺れないようにする（0.4 以下だと、団子型で両翼包囲に負け越した。0.5〜1 では大きく変わらない） */
const SLIP_KEEP = 0.6;
/** すり抜けで探す経由点の、縦横の間隔と、自分からの横のずれの上限（マス） */
const SLIP_GRID = 0.5;
const SLIP_SIDE = 4;
/** すり抜けで、もう部隊のそばにいるときに、今より近づくとみなす差（マス） */
const SLIP_CLOSER = 0.02;
/** すり抜けで、選んでいた経由点に着いたとみなす距離（マス） */
const SLIP_REACHED = 0.1;

/**
 * 目標「すり抜け」での、敵の本陣への向かい方（#212）：見えている敵と、戦っている味方の脇を抜けて、敵の本陣へ急ぐ（反応「通り抜ける」）。
 * rushTo と違い、敵の本陣の周りの敵（守備）も、敵が反応する距離ではなく接敵する距離だけ空けて避ける。戦っている部隊は動けないので、脇を通れるため。
 * - 道の値＝本陣の円の縁までの道の長さ＋道のそばの部隊の数×SLIP_BLOCK_COST。もうそばにいる部隊は、今より近づく道だけを数える
 * - まっすぐの道のそばに部隊がいなければ、まっすぐ向かう
 * - いれば、前に並べた経由点を 1 つ通る道のうち、値が一番小さい道を選ぶ。まっすぐの道か、選んでいた経由点の道より SLIP_KEEP 以上よいときだけ変える
 */
function slipToGoal(view: BattlefieldView): AimCandidate['order'] {
  const { self, enemyGoal: goal } = view;
  const direct: AimCandidate['order'] = { intent: { kind: 'goal' }, path: [goal], reaction: 'pass' };
  const obstacles = [
    ...view.enemies.map((enemy) => ({ pos: enemy.pos, clearance: view.combat.contactDistance + SLIP_ENEMY_MARGIN })),
    ...view.allies.filter((ally) => ally.engaged).map((ally) => ({ pos: ally.pos, clearance: SLIP_ALLY_CLEARANCE })),
  ].map(({ pos, clearance }) => ({ pos, clearance: Math.min(clearance, dist(pos, self.pos) - SLIP_CLOSER) }));
  const legCost = (from: Vec, to: Vec) =>
    dist(from, to) + SLIP_BLOCK_COST * obstacles.filter(({ pos, clearance }) => segmentDistance(pos, from, to).distance < clearance).length;
  // 本陣の円の縁に入れば勝ちなので、最後の区間は縁までで見る（中心まで見ると、中心の近くの守備は、どこを通っても避けられないことになる。PR #215 のレビュー）
  const goalCost = (from: Vec) => {
    const length = dist(from, goal);
    const rest = length > 0 ? Math.min((view.combat.goalRadius ?? 0) / length, 1) : 0;
    return legCost(from, { x: goal.x + (from.x - goal.x) * rest, y: goal.y + (from.y - goal.y) * rest });
  };
  const viaCost = (point: Vec) => legCost(self.pos, point) + goalCost(point);
  const straight = goalCost(self.pos);
  if (straight <= Math.max(dist(self.pos, goal) - (view.combat.goalRadius ?? 0), 0) + EPS) return direct;

  let best: { cost: number; point?: Vec } = { cost: straight - SLIP_KEEP };
  const current = view.currentIntent;
  if (current?.kind === 'move' && view.currentAim === 'raid' && dist(current.point, self.pos) > SLIP_REACHED) {
    const cost = viaCost(current.point) - SLIP_KEEP;
    if (cost < best.cost) best = { cost, point: current.point };
  }
  for (let y = Math.ceil(self.pos.y / SLIP_GRID) * SLIP_GRID; y <= view.fieldSize - SLIP_GRID; y += SLIP_GRID) {
    for (let x = SLIP_GRID * 2; x <= view.fieldSize - SLIP_GRID * 2; x += SLIP_GRID) {
      if (Math.abs(x - self.pos.x) > SLIP_SIDE) continue;
      const cost = viaCost({ x, y });
      if (cost < best.cost - EPS) best = { cost, point: { x, y } };
    }
  }
  return best.point ? { intent: { kind: 'move', point: best.point }, path: [best.point, goal], reaction: 'pass' } : direct;
}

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
 * （そこを通ると敵に反応することになるため）。最初の区間では、自分より後ろの敵は数えない。
 */
function routeBlocked(view: BattlefieldView, route: readonly Vec[]): boolean {
  const { self, reactionRadius } = view;
  return view.enemies.some((enemy) => nearRoute(enemy.pos, self.pos, route, reactionRadius));
}

/**
 * 守勢の部隊が、持ち場（置いた位置。#206）に着いたとみなす距離（マス）。味方に押されるなどで少しずれても、持ち場へ戻り続けないようにする
 * （前は、持ち場を自軍の本陣から 2 マスの円にしていた。0014・docs/decisions/0032-guard-post.md）
 */
const POST_REACH = 0.1;

/**
 * 狙い「自軍の本陣を守る」（作戦が「守勢」の部隊が迎え撃ちに出る）：索敵範囲で見えている敵のうち、自分から
 * 個性「迎撃」の段階の距離（PROTECT_RANGE）以内にいる敵の、自分に一番近い敵（同じなら先に並んでいる敵）へ向かう（#135）。
 * 点数は基本の狙いと同じで、優先順が先頭なので、援護・持ち場で待つより先に選ぶ（本陣を取られると負けるため）。
 * 作戦が「攻勢」の部隊と、迎え撃つ敵がいないときは選べない
 */
function interceptIntruder(view: BattlefieldView): AimCandidate | undefined {
  if (view.operation !== 'defense') return undefined;
  const { self, ownGoal } = view;
  const range = PROTECT_RANGE[view.traits.protect];
  // 待ち伏せの部隊は、自軍の本陣の前の範囲に見えている敵へ、自分から離れていても攻めかかる（どの部隊も同じ範囲の敵に向かうので、まとまって囲む。#221）
  const zone = { x: ownGoal.x, y: ownGoal.y + AMBUSH_FRONT };
  const ambushed = view.ambush ? nearestUnit(self.pos, view.enemies.filter((enemy) => dist(enemy.pos, zone) <= AMBUSH_RANGE + EPS)) : undefined;
  const intruder = ambushed ?? nearestUnit(self.pos, view.enemies.filter((enemy) => dist(enemy.pos, self.pos) <= range));
  if (!intruder) return undefined;
  return { aim: 'defend', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: intruder.id }, path: [intruder.pos], reaction: 'advance' } };
}

/**
 * 狙い「持ち場を守る」（作戦が「守勢」）での向かい方：持ち場（置いた位置。#206）で待つ。離れていれば持ち場へ戻る。
 * - 持ち場では、見えている敵がいれば、自分に一番近い敵の方へ、向きだけを先に変えておく（迎え撃ちに出たとき・接敵したときに振り向かずに済む。#135）。
 *   見えている敵がいなければ、前（敵の本陣のある側）を向いておく（#206）
 * - 持ち場が後ろ（自軍の本陣の側）にあれば、見えている一番近い敵か前を向いたまま、向きを変えずに下がる（後退。#163）。
 *   敵に背を向けて戻らないため（#206）。持ち場が前か横にあれば、ふつうに進む
 */
function holdPost(view: BattlefieldView): AimCandidate['order'] {
  const { self, post } = view;
  const nearest = nearestUnit(self.pos, view.enemies);
  const facing = nearest ? { face: nearest.id } : { front: true as const };
  if (dist(self.pos, post) <= POST_REACH) return { intent: { kind: 'hold', ...facing }, path: [], reaction: 'hold' };
  if (post.y < self.pos.y - EPS) return { intent: { kind: 'backstep', point: post, ...facing }, path: [post], reaction: 'hold' };
  return { intent: { kind: 'move', point: post }, path: [post], reaction: 'hold' };
}

/** 先読みで、敵が t 秒後にいる地点を探す刻み（秒） */
const LEAD_STEP = 0.05;
/**
 * 先読みで、敵が来る地点のどこまで近くに先に着ければ間に合うとみなすか（マス）と、求める余裕（秒）。
 * 接敵する距離（1 マス）の手前・余裕 0 秒で見積もると、ぎりぎりの場面（索敵 近距離の見本）で、回り込んでから
 * 敵が反応する距離に入ったところで後ろから追う形になり、1.02 マスまで迫って届かずに、蛇行するだけになった。
 * 0.5 マス・0.25 秒なら、その場面は間に合わない側に入って敵の目的へ真っすぐ向かい、中距離〜超遠距離の見本は先読みで倒せる
 * （#147 の確認中の比較。0 マス・0 秒でも蛇行しないが、中距離で倒すのが遅れる）
 */
const LEAD_REACH = 0.5;
const LEAD_MARGIN = 0.25;

/**
 * 目標の敵へ向かう先（#146）。止まっている敵と、交戦中の敵なら、敵の今の位置。
 * 進んでいる敵は、今の向きのまま、全部隊に共通の速さで真っすぐ進み続けると見て（敵の経路は武将に見えない）、
 * 敵が t 秒後にいる地点の LEAD_REACH 手前まで、自分が敵より LEAD_MARGIN 以上先に着ける（今の向きからの旋回＋移動の時間＋余裕が t 以下）一番早い地点へ向かう。
 * 敵が反応する距離に入ったあとは、シミュレーションの側で、敵の今の位置へ向かって追う（反応「進む」）。
 * 探すのは、敵が戦場の外へ出るまで。間に合う地点がなければ、敵が進む先でぶつかる味方の位置へ真っすぐ向かう（enemyObjective。蛇行しても意味がないため。ユーザーの指示）。
 * ぶつかる味方がいなければ、敵の今の位置へ向かう（#151 の前は自軍の本陣へ向かったが、索敵時の部隊が目標と逆へ引き返すので変えた。PR #159 のレビュー）。
 * reachable は、間に合う（先読みの地点か、敵の今の位置へ向かう）か
 * 判断のたびに計算し直す。
 * 地点そのものに着く時間で見積もる形や、地点で待って来る敵の方へ向き直す形も試したが、全部隊の速さが同じなので、
 * 間に合う地点が減るか、接敵したときに敵と同じだけ振り向くことになって、勝てる場面が減った（#146）
 */
function leadPoint(view: BattlefieldView, target: UnitView): { point: Vec; reachable: boolean } {
  // 交戦中の敵は、経路が残っていても（moving が true でも）その場で戦っているので、先読みしない（#147 のレビュー）
  if (target.moving === false || target.engaged) return { point: target.pos, reachable: true };
  const { speed } = view.combat;
  const vx = Math.cos(target.heading) * speed;
  const vy = Math.sin(target.heading) * speed;
  // 戦場の端に着くまでの時間（先読みで探すのは、ここまで）
  const exit = (p: number, v: number) => (v > EPS ? (view.fieldSize - p) / v : v < -EPS ? -p / v : Infinity);
  const end = Math.max(0, Math.min(exit(target.pos.x, vx), exit(target.pos.y, vy)));
  if (!Number.isFinite(end)) return { point: target.pos, reachable: true };
  const lead = leadSearch(view, target, end);
  if (lead) return { point: lead.point, reachable: true };
  return { point: enemyObjective(view, target.pos, enemyAt(target, view.combat.speed, end)) ?? target.pos, reachable: false };
}

/** 進んでいる敵が、今の向きのまま t 秒進んだ地点 */
function enemyAt(target: UnitView, speed: number, t: number): Vec {
  return { x: target.pos.x + Math.cos(target.heading) * speed * t, y: target.pos.y + Math.sin(target.heading) * speed * t };
}

/** 先読み（leadPoint）で、敵が end 秒後までに来る地点のうち、自分が間に合う一番早い地点と、敵がそこに来る時刻。なければ undefined */
function leadSearch(view: BattlefieldView, target: UnitView, end: number, unit: UnitView = view.self): { point: Vec; t: number } | undefined {
  for (let t = 0; t < end; t += LEAD_STEP) {
    const point = enemyAt(target, view.combat.speed, t);
    if (arrivalFrom(unit, point, LEAD_REACH, view.combat) + LEAD_MARGIN <= t + EPS) return { point, t };
  }
  return undefined;
}

/**
 * 自軍の本陣へ向かう敵（#176）が、本陣に着くまで（秒）。本陣へ向かっていなければ undefined。
 * 本陣へ向かう敵は、交戦しておらず、進んでいて（moving が false でない）、今の向きのまま進むと自軍の本陣の円に入り、
 * その道に、敵を止める味方（道から接敵する距離以内にいる、自分以外の味方）がいない敵。
 * 敵の行き先は見えないので、向きから推す。道に味方がいる敵は、その味方とぶつかるので数えない
 * （開戦直後は、敵のどの部隊も自軍の本陣の方へ進むので、味方の前線へ向かう敵まで数えると、攻勢の部隊がみな引き返すため）
 */
function timeToOwnGoal(view: BattlefieldView, enemy: UnitView): number | undefined {
  if (enemy.engaged || enemy.moving === false) return undefined;
  const radius = view.combat.goalRadius ?? 0;
  const ahead = enemyAt(enemy, 1, view.fieldSize * 2);
  const { distance, t } = segmentDistance(view.ownGoal, enemy.pos, ahead);
  if (t <= 0 || distance > radius + EPS) return undefined;
  if (enemyObjective(view, enemy.pos, view.ownGoal)) return undefined;
  return Math.max(0, dist(enemy.pos, view.ownGoal) - radius) / view.combat.speed;
}

/**
 * 進んでいる敵の目的の見込み（間に合わないときに、自分が真っすぐ向かう先）。敵が from から今の向きのまま to（戦場の端）まで進むとき、
 * 道から接敵する距離以内にいる味方があれば、そのうち敵が先に出会う味方の位置（敵はその味方とぶつかる）。なければ undefined
 */
function enemyObjective(view: BattlefieldView, from: Vec, to: Vec): Vec | undefined {
  let first: { pos: Vec; t: number } | undefined;
  for (const ally of view.allies) {
    const { distance, t } = segmentDistance(ally.pos, from, to);
    if (distance <= view.combat.contactDistance + EPS && t > 0 && t <= 1 && (!first || t < first.t)) first = { pos: ally.pos, t };
  }
  return first?.pos;
}

/** 個性「索敵時」の段階ごとの、向かう敵を選ぶ狙いの id と、候補にする敵の相性（自分から見て、この値以上の敵） */
const ON_SIGHT_ATTACK: Readonly<Partial<Record<TraitLevel<'onSight'>, { aim: AimId; minMatchup: number }>>> = Object.freeze({
  attack: { aim: 'attack', minMatchup: -1 },
  favorable: { aim: 'favorable', minMatchup: 1 },
  even: { aim: 'even', minMatchup: 0 },
});

/**
 * 個性「索敵時」（#157）：攻勢の部隊が、索敵範囲で敵が見えたときの狙い（目標の地点に着く前も、着いたあとも。#170）。
 * 段階に合う敵が見えていないときと、直進では undefined（目標へ向かう）。いつ効くかは個性「指示」で決まる（offenseAim。#172。前の段階「目標優先」は直進にした）。
 * - 突撃・有利攻・互角攻：段階に合う敵（相性が ON_SIGHT_ATTACK 以上）のうち一番近い敵（同じなら先に並んでいる敵）へ向かう。
 *   一度決めた敵は、見えなくなるか倒れるまで追い続ける（もっと近い敵が現れても乗り換えない。旋回の途中で乗り換えると、回り直して時間を失うため。#144）。
 *   動いている敵へは、進む先を先読みした地点へ向かう（leadPoint。#146）。
 *   反応は、突撃なら、間に合う見込みか、反応する距離の中で近づいてくる敵のとき「進む」、ほかは「通り抜ける」（#147）。
 *   有利攻・互角攻は「通り抜ける」（「進む」だと、シミュレーションが反応する距離の中の敵を選ぶので、段階に合わない敵へも向かうため）
 * - 誘引：狙い「敵を誘い出す」（lureAim）。誘い出す相手が見えていなければ undefined（目標へ向かう）。#158 では個性「到達後」の段階だったが、
 *   着く前に索敵時で戦い始めると効かないので、索敵時に移した（#170）
 * - 静観：その場で待ち、一番近い敵の方へ向きを変えておく（反応「その場で戦う」）
 * 段階「引く」は、見えたら引くだけでは釣り出しにならないので外した（PR #159。釣り出しは別の Issue で決める）
 */
function onSightAim(view: BattlefieldView): AimCandidate | undefined {
  const level = view.traits.onSight;
  if (level === 'proceed' || view.enemies.length === 0) return undefined;
  if (level === 'lure') return lureAim(view);
  const { self } = view;
  if (level === 'stop') {
    const nearest = nearestUnit(self.pos, view.enemies)!;
    return { aim: 'halt', score: AIM_SCORE.base, order: { intent: { kind: 'hold', face: nearest.id }, path: [], reaction: 'hold' } };
  }
  const rule = ON_SIGHT_ATTACK[level]!;
  return pursueAim(view, rule.aim, rule.minMatchup, level === 'attack');
}

/** enemy が、今の向きのまま動いて、self へ近づいてくるか（止まっている敵は近づいてこない） */
function approachingTo(self: UnitView, enemy: UnitView): boolean {
  const toSelf = { x: self.pos.x - enemy.pos.x, y: self.pos.y - enemy.pos.y };
  return enemy.moving !== false && Math.cos(enemy.heading) * toSelf.x + Math.sin(enemy.heading) * toSelf.y > 0;
}

/**
 * 見えている敵へ向かう狙い（索敵時の突撃・有利攻・互角攻で共通。#157。#158 では到達後の攻撃でも使っていたが、到達後は #170 でなくした）。
 * 相性が minMatchup 以上の敵のうち一番近い敵へ向かい、一度決めた敵は、見えなくなるか倒れるまで追い続ける（狙い aim を続けているあいだ）。
 * 動いている敵へは先読みの地点へ向かう。advance なら、間に合う見込みか、反応する距離の中で近づいてくる敵のとき反応「進む」、ほかは「通り抜ける」。
 * 向かう敵がいなければ undefined
 */
function pursueAim(view: BattlefieldView, aim: AimId, minMatchup: number, advance: boolean): AimCandidate | undefined {
  const { self } = view;
  const current = view.currentIntent;
  const kept = view.currentAim === aim && current?.kind === 'attack' ? view.enemies.find((enemy) => enemy.id === current.target) : undefined;
  const target = kept ?? nearestUnit(self.pos, view.enemies.filter((enemy) => matchup(self.type, enemy.type) >= minMatchup));
  if (!target) return undefined;
  const lead = leadPoint(view, target);
  // 敵が反応する距離の中にいて、こちらへ近づいてくるなら、間に合わない見込みでも反応して迎え撃つ（すれ違わないため。#147）
  const engage = lead.reachable || (dist(self.pos, target.pos) <= view.reactionRadius + EPS && approachingTo(self, target));
  return {
    aim,
    score: AIM_SCORE.base,
    order: { intent: { kind: 'attack', target: target.id }, path: [lead.point], reaction: advance && engage ? 'advance' : 'pass' },
  };
}

/** 誘い出しで、止まる地点を、迎撃の距離より内側にする量（マス）。ちょうどの距離だと、計算の誤差で迎撃の距離の外になることがあるため */
const LURE_STOP_INSIDE = 0.1;
/** 誘い出しで、相手の敵へ近づくときに止まる、相手からの距離（迎撃の距離の値より少し内側。広い順。#158） */
const LURE_STOPS: readonly number[] = Object.freeze([...Object.values(PROTECT_RANGE)].sort((a, b) => b - a).map((d) => d - LURE_STOP_INSIDE));
/** 誘い出しで出す地点を丸める単位（同じ指示が小さな誤差で揺れないようにする） */
const LURE_ROUNDING = 0.01;
/** 誘い出しで、止まる地点に着いたとみなす誤差（マス） */
const LURE_STOP_REACH = 0.05;
/** 誘い出しで、後退するときの下がる先の、相手からの距離（マス）。判断のたびに、相手の今の位置から出し直す */
const LURE_RETREAT = LURE_STOPS[0] + 2;
/** 誘い出しで、前の判断から相手が動いていないとみなす量（マス）。追ってくる敵は、1 回の判断のあいだ（0.5 秒）に 0.4 マス進む */
const LURE_STALL = 0.1;
/** 誘い出しで、相手が「こちらへ向かってくる」とみなす、相手の向きとこちらへの方向の差の上限 */
const LURE_COMING_ANGLE = Math.PI / 6;
/** 誘い出しで、こちらへ向かってくる敵を相手に選ぶ距離の上限（迎撃の一番広い距離。それより遠い敵は、迎え撃ちに出てきた敵ではない） */
const LURE_COMING_RANGE = Math.max(...Object.values(PROTECT_RANGE));

/**
 * 狙い「敵を誘い出す」（索敵時の誘引。#158 で到達後の段階として作り、#170 で索敵時に移した）。
 * - 相手：誘い出している敵が見えていれば、その敵。いなければ、見えている敵のうち、交戦していなくて、止まっている（持ち場で待つ）か、
 *   迎え撃ちに出てこちらへ向かってくるように見える（looksComing）敵の一番近い敵。相手がいなければ undefined（目標へ向かう）
 * - 相手がこちらへ向かってくれば、相手の方を向いたまま、相手から離れる向きに後退する（#163）。下がる先は相手から LURE_RETREAT の地点。接敵したら戦う。
 *   向かってくるかは、前の判断の相手の位置（指示の覚え書き watch）から実際に近づいたかで見る（初めて選んだ相手だけ向きで見る）
 * - 相手が離れていけば、追って攻める（誘い出しどうしで、近づく・下がるを繰り返さないため。PR #171 のレビュー）
 * - 近づいてこなければ、相手から LURE_STOPS の距離の地点で、それぞれ 1 回の判断のあいだ止まりながら近づく
 *   （止まっているあいだに相手が出てきたかを確かめる。判断の間隔のあいだ近づき続けると、気づく前に接敵するため）。
 *   一番近い地点でも出てこなければ、相手へ向かって戦う
 */
function lureAim(view: BattlefieldView): AimCandidate | undefined {
  const { self } = view;
  const current = view.currentIntent;
  // 前の判断も誘い出しなら、そのときの相手（攻めていればその敵、ほかは覚え書き watch の敵）
  const watch = view.currentAim === 'lure' && current && current.kind !== 'attack' && current.kind !== 'goal' ? current.watch : undefined;
  const currentTarget = view.currentAim === 'lure' && current?.kind === 'attack' ? current.target : watch?.id;
  /**
   * enemy が、迎え撃ちに出て、こちらへ向かってきているように見えるか：動いていて、交戦していなくて、向きがこちらから LURE_COMING_ANGLE 以内で、
   * LURE_COMING_RANGE 以内にいる（こちらの本陣へ向かう通りすがりの敵を、相手に選ばないため。PR #165 のレビュー）。
   * 向きだけで見るので、こちらを向いたまま下がる敵（後退）も向かってくるように見える。相手を選ぶときだけに使い、選んだあとは実際に近づいたかで見る（approached）
   */
  const looksComing = (enemy: UnitView) => {
    if (enemy.moving === false || enemy.engaged || dist(self.pos, enemy.pos) > LURE_COMING_RANGE + EPS) return false;
    const toSelf = Math.atan2(self.pos.y - enemy.pos.y, self.pos.x - enemy.pos.x);
    return Math.abs(Math.atan2(Math.sin(toSelf - enemy.heading), Math.cos(toSelf - enemy.heading))) <= LURE_COMING_ANGLE;
  };
  const target = (currentTarget === undefined ? undefined : view.enemies.find((enemy) => enemy.id === currentTarget))
    ?? nearestUnit(self.pos, view.enemies.filter((enemy) => !enemy.engaged && (enemy.moving === false || looksComing(enemy))));
  if (!target) return undefined;
  const order = (o: AimCandidate['order']): AimCandidate => ({ aim: 'lure', score: AIM_SCORE.base, order: o });
  const seen = { id: target.id, at: { ...target.pos } };
  const away = { x: self.pos.x - target.pos.x, y: self.pos.y - target.pos.y };
  const distance = Math.hypot(away.x, away.y);
  // 重なっていて向きが決まらなければ、自軍の本陣の方を「離れる向き」とする
  const dir = distance > EPS ? { x: away.x / distance, y: away.y / distance } : { x: 0, y: -1 };
  const clamp = (value: number) => Math.round(Math.min(Math.max(value, 0), view.fieldSize) / LURE_ROUNDING) * LURE_ROUNDING;
  const at = (d: number): Vec => ({ x: clamp(target.pos.x + dir.x * d), y: clamp(target.pos.y + dir.y * d) });
  const retreatPoint = at(Math.max(LURE_RETREAT, distance + LURE_STOP_REACH));
  /**
   * 相手がこちらへ向かってくるか。前の判断から同じ相手を見ていれば、そのときの相手の位置（watch.at）から、こちらへの向きに LURE_STALL より近づいたか。
   * 経路が残っていて「動いている」ように見えても、ふさがれて止まっている敵（PR #165 のレビュー）や、こちらを向いたまま下がる敵（PR #171 のレビュー）は近づかない。
   * 初めて見る相手なら、向きで見る（looksComing）
   */
  const approached = watch?.id === target.id ? (target.pos.x - watch.at.x) * dir.x + (target.pos.y - watch.at.y) * dir.y : undefined;
  const coming = approached !== undefined ? approached > LURE_STALL : looksComing(target);
  if (coming && !target.engaged) {
    return order({ intent: { kind: 'backstep', point: retreatPoint, face: target.id, watch: seen }, path: [retreatPoint], reaction: 'pass' });
  }
  const attack = () => order({ intent: { kind: 'attack', target: target.id }, path: [target.pos], reaction: 'advance' });
  // 相手が離れていく（持ち場へ戻る、こちらを誘い出そうと下がる）なら、追って攻める
  // （誘い出しどうしだと、近づいたら下がる・下がったら近づくを繰り返して、どちらも動かなくなるため。PR #171 のレビュー）
  if (approached !== undefined && approached < -LURE_STALL) return attack();
  // 交戦中か、一番近い地点より近ければ、相手へ向かって戦う
  const last = LURE_STOPS[LURE_STOPS.length - 1];
  if (target.engaged || distance < last - LURE_STOP_REACH) return attack();
  const stop = LURE_STOPS.find((d) => Math.abs(distance - d) <= LURE_STOP_REACH);
  if (stop !== undefined) {
    const point = at(stop);
    // この地点で、前の判断から止まっていれば、次の地点へ進む（一番近い地点なら、相手へ向かって戦う）
    const waited = current?.kind === 'hold' && currentTarget === target.id && current.point !== undefined && dist(current.point, point) <= LURE_STOP_REACH;
    if (!waited) return order({ intent: { kind: 'hold', point, face: target.id, watch: seen }, path: [], reaction: 'pass' });
    const next = LURE_STOPS.find((d) => d < stop - LURE_STOP_REACH);
    if (next === undefined) return attack();
    const nextPoint = at(next);
    return order({ intent: { kind: 'move', point: nextPoint, watch: seen }, path: [nextPoint], reaction: 'pass' });
  }
  // 止まる地点のあいだにいれば、次に近い地点へ向かう
  const next = LURE_STOPS.find((d) => d < distance)!;
  const point = at(next);
  return order({ intent: { kind: 'move', point, watch: seen }, path: [point], reaction: 'pass' });
}

/**
 * 攻勢の部隊の基本の狙い。
 * - 個性「索敵時」で、見えた敵への狙いがあればそれを選ぶ（onSightAim。#157）。個性「指示」が「軽視」なら、いつでも。
 *   「忠実」なら、目標の地点に着いたあとから（目標が本陣なら地点がないので、本陣に着くまで効かない。#172）
 *   （#158 では、着いたあとを個性「到達後」で決めていたが、段階が索敵時と重なるのでなくした。#170）
 * - そうでなければ、指示「目標」が本陣以外で、まだ地点に着いていなければ「目標の地点へ向かう」（地点を経由して敵の本陣へ。#148）、
 *   着いていれば（目標が本陣なら）「敵の本陣を目指す」（rushGoal。目標が「すり抜け」なら slipToGoal。#212）
 */
function offenseAim(view: BattlefieldView): AimCandidate {
  const onSight = view.traits.orders === 'disregard' || view.objectiveReached ? onSightAim(view) : undefined;
  if (onSight) return onSight;
  // 目標の地点に着いたか（objectiveReached）は、地点のある目標でだけ true になる。目標が本陣なら、ずっと着く前
  const point = view.objectiveReached ? undefined : objectivePoint(view.objective, view.enemyGoal, view.fieldSize);
  if (point) return { aim: 'objective', score: AIM_SCORE.base, order: rushTo(view, point, 'objective') };
  return { aim: 'raid', score: AIM_SCORE.base, order: slipsThrough(view) ? slipToGoal(view) : rushGoal(view) };
}

/** 部隊の基本の狙い。作戦が「守勢」なら「持ち場を守る」、「攻勢」なら指示「目標」で決まる狙い（offenseAim） */
function baseAim(view: BattlefieldView): AimCandidate {
  if (view.operation === 'defense') return { aim: 'post', score: AIM_SCORE.base, order: holdPost(view) };
  return offenseAim(view);
}

/**
 * 武将：全部隊が同じ判断を使う。狙いの候補（個性で足すものを含む）に点数を付け、一番高い狙いを選ぶ。
 * 同じ点数なら AIM_PRIORITY の順（守勢の迎え撃ち → 援護 → 基本の狙い）
 */
const general: Commander = {
  id: 'general',
  name: '武将',
  description: '役割が正面・迂回なら敵の本陣を目指し（どこから攻め込むかは指示「目標」で決まる）、守備なら自軍の本陣を守る。予備は、攻めに出るまで守備と同じ。待ち伏せは、本陣の前に入った敵へまとまって攻めかかり、攻めが止んだら反撃に出る。部隊の動き方は、部隊の個性で決まる。',
  aims: AIM_PRIORITY,
  decide: (view) => chooseAim([interceptIntruder(view), supportAlly(view), baseAim(view)], AIM_PRIORITY),
};

/** 全部隊に付ける武将の id */
export const GENERAL_ID = general.id;

export const COMMANDERS: Readonly<Record<string, Commander>> = Object.freeze({
  [general.id]: general,
});

/**
 * 個性 id が、この作戦と個性の組み合わせの部隊の動きに効くか（画面の注記に使う）。
 * - 予備は、攻めに出るまで守勢、出たあとは攻勢・すり抜けなので、どちらかで効けば効く（#216）。待ち伏せも同じ（出たあとは攻勢・本陣。#221）
 * - 迎撃は、守勢の部隊だけで効く（攻勢の部隊が本陣へ向かう敵を止めに戻るかは援護で決まる。#176）
 * - 指示は、攻勢で、索敵時が「直進」以外の部隊だけで効く（直進なら、敵に反応しないので忠実と同じ）
 * - 索敵時は、攻勢で、指示が「軽視」か、目標に地点がある（本陣・すり抜け以外。地点に着いたあとから効く）の部隊だけで効く（#172）
 */
export function traitInEffect(traits: Traits, operation: Operation, id: TraitId, objective: Objective = DEFAULT_OBJECTIVE): boolean {
  if (operation === 'reserve') return traitInEffect(traits, 'defense', id) || traitInEffect(traits, 'offense', id, RESERVE_OBJECTIVE);
  if (operation === 'ambush') return traitInEffect(traits, 'defense', id) || traitInEffect(traits, 'offense', id, AMBUSH_OBJECTIVE);
  if (id === 'protect') return operation === 'defense';
  if (id === 'orders') return operation === 'offense' && traits.onSight !== 'proceed';
  if (id === 'onSight') return operation === 'offense' && (traits.orders === 'disregard' || OBJECTIVES[objective].offset !== undefined);
  return true;
}

/** 盤面の駒に付ける印。動き方の目立つ作戦（守勢・予備・待ち伏せ）を 1 文字で示す。なければ undefined（待ち・戦い方の印は、個性とともに削除した。#142） */
export function traitMark(_traits: Traits, operation: Operation): string | undefined {
  if (operation === 'defense') return '陣';
  if (operation === 'reserve') return '予';
  if (operation === 'ambush') return '伏';
  return undefined;
}
