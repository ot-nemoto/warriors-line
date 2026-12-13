import { nearestUnit, type BattlefieldView, type CombatRules, type Commander, type UnitView } from '../core/commander';
import { EPS } from '../core/config';
import { dist } from '../core/geometry';
import { matchup } from '../core/matchup';
import { objectivePoint, type Operation } from '../core/operations';
import type { TraitId, Traits } from '../core/traits';
import type { Vec } from '../core/types';
import { AIM_SCORE, AIM_PRIORITY, chooseAim, PROTECT_RANGE, type AimCandidate } from './aims';

/*
 * 武将は 1 人だけ（#100）。全部隊が同じ判断を使い、部隊の違いは個性だけで出す。
 * 基本の狙いは、攻勢なら指示「目標」で決まる狙い（既定は「敵の本陣を目指す」）、守勢なら「持ち場を守る」。個性で、ほかの狙いの候補を足したり、向かい方を変えたりする（docs/decisions/0008）。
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
  return arrivalAt(view, target.pos, view.combat.contactDistance);
}

/** 自分が、地点 point から距離 reach の手前まで着く時間（秒）。今の向きからの旋回の時間＋移動の時間 */
function arrivalAt(view: BattlefieldView, point: Vec, reach: number): number {
  const { self, combat } = view;
  const dx = point.x - self.pos.x;
  const dy = point.y - self.pos.y;
  const turn = Math.abs(Math.atan2(Math.sin(Math.atan2(dy, dx) - self.heading), Math.cos(Math.atan2(dy, dx) - self.heading)));
  return Math.max(0, Math.hypot(dx, dy) - reach) / combat.speed + turn / combat.turnSpeed;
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
    for (const x of PUSH_DETOUR_XS) {
      const point = { x, y: blocker.pos.y };
      const length = dist(self.pos, point) + dist(point, goal);
      if (length > limit || routeBlocked(avoidable, [point, goal])) continue;
      if (!best || length < best.length - EPS) best = { point, length };
    }
    if (best) return detour(best.point);
  }
  return direct;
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

/** 守勢の部隊が待つ、自軍の本陣の中心からの距離 */
const POST_DISTANCE = 2;
/** 持ち場の戻り先を丸める単位（同じ指示が小さな誤差で揺れないようにする） */
const POST_ROUNDING = 0.01;

/**
 * 狙い「自軍の本陣を守る」（作戦が「守勢」の部隊が迎え撃ちに出る）：索敵範囲で見えている敵のうち、自分から
 * 個性「迎撃」の段階の距離（PROTECT_RANGE）以内にいる敵の、自分に一番近い敵（同じなら先に並んでいる敵）へ向かう（#135）。
 * 点数は基本の狙いと同じで、優先順が先頭なので、援護・持ち場で待つより先に選ぶ（本陣を取られると負けるため）。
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
 * 攻勢の部隊の基本の狙い。指示「目標」が本陣以外で、まだ地点に着いていなければ「目標の地点へ向かう」（地点を経由して敵の本陣へ。#148）、
 * そうでなければ「敵の本陣を目指す」（rushGoal）。
 * 途中で見えた敵へ向かう個性「交戦」（前の名前は「目標」。近くの敵・相性のいい敵・動く敵の先読み）は、#151 でいったん削除した（docs/decisions/0017）
 */
function offenseAim(view: BattlefieldView): AimCandidate {
  const point = view.objectiveReached ? undefined : objectivePoint(view.objective, view.enemyGoal);
  if (point) return { aim: 'objective', score: AIM_SCORE.base, order: rushTo(view, point, 'objective') };
  return { aim: 'raid', score: AIM_SCORE.base, order: rushGoal(view) };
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
  description: '作戦が攻勢なら敵の本陣を目指し（どこから攻め込むかは指示「目標」で決まる）、守勢なら自軍の本陣を守る。部隊の動き方は、部隊の個性で決まる。',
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
 * - 迎撃は、守勢の部隊だけで効く（攻勢の部隊は止めに戻らない）
 */
export function traitInEffect(_traits: Traits, operation: Operation, id: TraitId): boolean {
  if (id === 'protect') return operation === 'defense';
  return true;
}

/** 盤面の駒に付ける印。動き方の目立つ作戦（守勢）を 1 文字で示す。なければ undefined（待ち・戦い方の印は、個性とともに削除した。#142） */
export function traitMark(_traits: Traits, operation: Operation): string | undefined {
  if (operation === 'defense') return '陣';
  return undefined;
}
