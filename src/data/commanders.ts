import { nearestUnit, type BattlefieldView, type Commander, type UnitView } from '../core/commander';
import { EPS } from '../core/config';
import { dist } from '../core/geometry';
import { matchup } from '../core/matchup';
import type { TraitId } from '../core/traits';
import type { Vec } from '../core/types';
import { AIM_SCORE, chooseAim, MATCHUP_REACH, PROTECT_RANGE, SUPPORT_MATCHUP_WEIGHT, SUPPORT_REACH, type AimCandidate, type AimId } from './aims';

/** 狙い「近くの敵を討つ」：一番近い敵へまっすぐ向かう。敵がいなければ選べない */
function strikeNearest(view: BattlefieldView): AimCandidate | undefined {
  const enemy = nearestUnit(view.self.pos, view.enemies);
  if (!enemy) return undefined;
  return { aim: 'strike', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: enemy.id }, path: [enemy.pos], reaction: 'advance' } };
}

/**
 * 狙い「相性の良い敵を攻める」（個性「相性」）：距離から「ずらす幅 × 相性」を引いた見かけの距離が一番近い敵へまっすぐ向かう
 * （有利な敵は近く、不利な敵は遠くに見る。同じなら先に並んでいる敵）。
 * 選んだ敵が一番近い敵で、しかも有利でなければ、「近くの敵を討つ」と同じなので選べない。相性を見ない段階と、敵がいないときも選べない
 */
function strikeFavoured(view: BattlefieldView): AimCandidate | undefined {
  const reach = MATCHUP_REACH[view.traits.matchup];
  const nearest = nearestUnit(view.self.pos, view.enemies);
  if (reach <= 0 || !nearest) return undefined;
  let best = nearest;
  let bestDistance = Infinity;
  for (const enemy of view.enemies) {
    const distance = dist(view.self.pos, enemy.pos) - reach * matchup(view.self.type, enemy.type);
    if (distance < bestDistance) {
      best = enemy;
      bestDistance = distance;
    }
  }
  if (best === nearest && matchup(view.self.type, best.type) <= 0) return undefined;
  return { aim: 'matchup', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: best.id }, path: [best.pos], reaction: 'advance' } };
}

/**
 * 援護で見積もる、units の力。残兵の合計で、各部隊の残兵に、opponents との相性の平均に応じた倍率
 * （有利なら SUPPORT_MATCHUP_WEIGHT 倍、不利ならその逆数）を掛ける
 */
function supportPower(units: readonly UnitView[], opponents: readonly UnitView[]): number {
  let power = 0;
  for (const unit of units) {
    let edge = 0;
    for (const opponent of opponents) edge += matchup(unit.type, opponent.type);
    power += unit.strength * SUPPORT_MATCHUP_WEIGHT ** (edge / opponents.length);
  }
  return power;
}

/**
 * 狙い「劣勢な味方を援護する」（個性「援護」）：届く範囲にいる交戦中の味方のうち、一番劣勢な味方の周りの敵へ向かう。
 * 味方の周り（索敵範囲以内）の敵と味方（自分を除く）の力を比べ、敵の側が強ければ劣勢とみなす（劣勢の度合いは、力の比）。
 * 同じ度合いなら近い味方、それも同じなら先に並んでいる味方。向かう敵は、その味方の周りの敵のうち、自分に一番近い敵。
 * 援護しない段階のとき、自分が交戦中のとき（自分の戦いを離れられないため）、劣勢な味方がいないときは選べない
 */
function supportAlly(view: BattlefieldView): AimCandidate | undefined {
  const { self, sightRadius } = view;
  const reach = SUPPORT_REACH[view.traits.support];
  if (reach <= 0 || self.engaged) return undefined;
  let best: { foes: UnitView[]; ratio: number; distance: number } | undefined;
  for (const ally of view.allies) {
    const distance = dist(self.pos, ally.pos);
    if (!ally.engaged || distance > reach) continue;
    const foes = view.enemies.filter((enemy) => dist(ally.pos, enemy.pos) <= sightRadius);
    if (foes.length === 0) continue;
    const friends = view.allies.filter((other) => dist(ally.pos, other.pos) <= sightRadius);
    const ratio = supportPower(foes, friends) / supportPower(friends, foes);
    if (ratio <= 1) continue;
    if (!best || ratio > best.ratio || (ratio === best.ratio && distance < best.distance)) best = { foes, ratio, distance };
  }
  const target = best && nearestUnit(self.pos, best.foes);
  if (!target) return undefined;
  return { aim: 'support', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: target.id }, path: [target.pos], reaction: 'advance' } };
}

/**
 * 個性「守り」で足す、狙い「自軍の本陣を守る」：自軍の本陣から守る範囲以内にいる敵のうち、本陣に一番近い敵
 * （同じなら自分に近い敵、それも同じなら先に並んでいる敵）を、自分のほうが本陣に近い（間に入れる）なら止めに行く。
 * 点数は、敵が本陣に近いほど高い（範囲の端で base、本陣の中心で decisive）ので、ほかの狙いより先に選ぶ。
 * 戻らない段階のとき、自分が交戦中のとき（戦いを離れられないため）、範囲に敵がいないときは選べない。
 * 本陣に一番近い敵より自分が本陣から遠いときも選ばず、型の決まりに任せる（進む速さはどの部隊も同じなので、追っても間に入れない。
 * その外側の敵を止めに行くと、本陣の目の前の敵を放っておくことになるため。#99 のレビュー）
 */
function protectGoal(view: BattlefieldView): AimCandidate | undefined {
  const { self, ownGoal } = view;
  const range = PROTECT_RANGE[view.traits.protect];
  if (range <= 0 || self.engaged) return undefined;
  const mine = dist(self.pos, ownGoal);
  let best: { enemy: UnitView; toGoal: number; toSelf: number } | undefined;
  for (const enemy of view.enemies) {
    const toGoal = dist(enemy.pos, ownGoal);
    if (toGoal > range) continue;
    const toSelf = dist(self.pos, enemy.pos);
    if (!best || toGoal < best.toGoal || (toGoal === best.toGoal && toSelf < best.toSelf)) best = { enemy, toGoal, toSelf };
  }
  if (!best || mine >= best.toGoal) return undefined;
  const score = AIM_SCORE.base + (AIM_SCORE.decisive - AIM_SCORE.base) * (1 - best.toGoal / range);
  return { aim: 'defend', score, order: { intent: { kind: 'attack', target: best.enemy.id }, path: [best.enemy.pos], reaction: 'advance' } };
}

/** 狙い「敵の本陣を目指す」：敵の本陣へまっすぐ向かう */
function rushGoal(view: BattlefieldView): AimCandidate {
  return { aim: 'raid', score: AIM_SCORE.base, order: { intent: { kind: 'goal' }, path: [view.enemyGoal], reaction: 'advance' } };
}

/**
 * 突撃型の狙いの候補と優先順：一番近い敵を討ち、敵がいなければ本陣を目指す。
 * 個性「援護」「相性」があれば、劣勢な味方の援護と、相性の良い敵を先に考える（どれも同じ点数なので、優先順で選ぶ）。
 * 援護を相性より先にするのは、劣勢な味方を放っておくと、全滅（負け条件）に近づくため。
 * 個性「守り」の「自軍の本陣を守る」は、点数がほかより高いので先に選ぶ（範囲のちょうど端で同じ点数のときのため、優先順でも先頭）
 */
const CHARGER_AIMS: readonly AimId[] = ['defend', 'support', 'matchup', 'strike', 'raid'];
/** 突撃型の狙いの候補（守りを除く。待機型では「時機を待つ」をこの前に入れるので、守りは型ごとに先頭に足す） */
const chargerCandidates = (view: BattlefieldView) => [supportAlly(view), strikeFavoured(view), strikeNearest(view), rushGoal(view)];

/** 突撃型：開戦から一番近い敵へ向かう */
const charger: Commander = {
  id: 'charger',
  name: '突撃型',
  description: '開戦からすぐに一番近い敵へ向かい、敵がいなければ敵の本陣を目指す。個性「相性」があると、兵種の相性が有利な敵を選んで向かう。個性「援護」があると、劣勢な味方を先に助けに行く。',
  traits: ['matchup', 'support', 'protect'],
  aims: CHARGER_AIMS,
  decide: (view) => chooseAim([protectGoal(view), ...chargerCandidates(view)], CHARGER_AIMS),
};

/** 待機型が動き出す、敵との中心間の距離 */
const WAITER_ALERT_DISTANCE = 3;
/** 待機型が、きっかけがなくても動き出す開戦からの秒数（待機型どうしでも戦いが始まるように） */
export const WAITER_PATIENCE = 30;

/**
 * 狙い「時機を待つ」：味方の接敵か、敵の接近か、一定の時間がたつまでその場で待つ。
 * きっかけが起きたら選べない。一度動き出したら、きっかけ（接敵した味方や近づいた敵）が消えても待機に戻らない
 */
function waitForCue(view: BattlefieldView): AimCandidate | undefined {
  if (view.currentIntent && view.currentIntent.kind !== 'hold') return undefined;
  const allyContacted = view.self.contacted || view.allies.some((ally) => ally.contacted);
  const enemyNear = view.enemies.some((enemy) => dist(view.self.pos, enemy.pos) <= WAITER_ALERT_DISTANCE);
  const waitedEnough = view.time >= WAITER_PATIENCE;
  if (allyContacted || enemyNear || waitedEnough) return undefined;
  return { aim: 'wait', score: AIM_SCORE.base, order: { intent: { kind: 'hold' }, path: [], reaction: 'hold' } };
}

/** 待機型の狙いの候補と優先順：きっかけまで待ち、そのあとは突撃型と同じ */
const WAITER_AIMS: readonly AimId[] = ['defend', 'wait', ...CHARGER_AIMS.filter((aim) => aim !== 'defend')];

/** 待機型：味方の接敵か、敵の接近まで動かない。それもないまま一定の時間がたったら動き出す */
const waiter: Commander = {
  id: 'waiter',
  name: '待機型',
  description: `味方のだれかが接敵するか、敵が${WAITER_ALERT_DISTANCE}マスまで近づくまでその場で待ち、そのあとは突撃型と同じに動く。どちらも起きなくても、開戦から${WAITER_PATIENCE}秒たったら動き出す。`,
  traits: ['matchup', 'support', 'protect'],
  aims: WAITER_AIMS,
  decide: (view) => chooseAim([protectGoal(view), waitForCue(view), ...chargerCandidates(view)], WAITER_AIMS),
};

/** 本陣狙い型が進む、戦場の端からの距離 */
const RAIDER_LANE_MARGIN = 0.5;
/** 本陣狙い型が回り込み先を選ぶとき、敵を数える進路からの距離 */
const RAIDER_THREAT_DISTANCE = 3;
/** 本陣狙い型が回り込み先を変えるのに必要な、敵の数の差 */
const RAIDER_SWITCH_MARGIN = 2;
/** 本陣狙い型が曲がり角に着いたとみなす、曲がり角の高さとの差 */
const RAIDER_TURN_TOLERANCE = 0.05;
/** 本陣狙い型が「引く」をやめて突っ込む、敵の本陣の中心からの距離 */
const RAIDER_PUSH_DISTANCE = 2.5;

/** 読みのある本陣狙い型が、反対の端へ移るときに横切る高さを探す刻み */
const RAIDER_CROSS_STEP = 0.5;
/** 読みのある本陣狙い型が、移る先の端に着いたとみなす、端の x との差 */
const RAIDER_CROSS_REACHED = 0.1;

/** 点 p から線分 a–b までの距離と、線分の上での位置（0 が a、1 が b） */
function segmentDistance(p: Vec, a: Vec, b: Vec): { distance: number; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2 : 0;
  const clamped = Math.min(Math.max(t, 0), 1);
  return { distance: dist(p, { x: a.x + dx * clamped, y: a.y + dy * clamped }), t };
}

/**
 * 自分の位置から route の地点を順にたどる道が、詰まりそうか。
 * 読みの範囲の中に見えている敵のうち、道から索敵範囲以内にいる敵がいれば詰まりそうとみなす
 * （そこを通ると敵を見つけて引くことになるため）。最初の区間では、自分より後ろの敵は数えない。
 */
function routeBlocked(view: BattlefieldView, route: readonly Vec[]): boolean {
  const { self, insightRange, sightRadius } = view;
  const seen = view.enemies.filter((enemy) => dist(self.pos, enemy.pos) <= insightRange);
  let from = self.pos;
  for (const [i, to] of route.entries()) {
    const start = from;
    if (seen.some((enemy) => {
      const { distance, t } = segmentDistance(enemy.pos, start, to);
      return distance <= sightRadius && (i > 0 || t > 0);
    })) return true;
    from = to;
  }
  return false;
}

/**
 * 反対の端 lanePoint へ移る道。今の高さから自陣の側へ刻みながら、横切って端に着き、端を進む道が
 * 詰まりそうでない高さを探す（下がるほど遠回りになるので、一番高いところを選ぶ）。見つからなければ undefined
 */
function crossingRoute(view: BattlefieldView, lanePoint: Vec): Vec[] | undefined {
  for (let y = Math.min(view.self.pos.y, lanePoint.y); y >= RAIDER_CROSS_STEP - EPS; y -= RAIDER_CROSS_STEP) {
    const route = [{ x: lanePoint.x, y }, lanePoint];
    if (!routeBlocked(view, route)) return route;
  }
  return undefined;
}

/**
 * 本陣狙い型の、狙い「敵の本陣を目指す」での向かい方：戦場の端のうち敵の少ない側を進み、横から敵の本陣へ回り込む。
 * 個性「読み」があれば、通り道の先をふさぐ敵を見て、待ったり反対の端へ移ったりする
 */
function raidAlongEdge(view: BattlefieldView): AimCandidate['order'] {
  const { self, enemyGoal, fieldSize } = view;
  // 本陣の手前（自軍の側）で、端から本陣へ曲がる地点
  const forward = enemyGoal.y > fieldSize / 2 ? 1 : -1;
  const turnY = enemyGoal.y - forward * 1.5;
  // 追い越した敵は数えない（前方の敵だけが進路をふさぐ）
  const ahead = view.enemies.filter((enemy) => (enemy.pos.y - self.pos.y) * forward > 0);
  const lanes = [RAIDER_LANE_MARGIN, fieldSize - RAIDER_LANE_MARGIN].map((x) => ({
    point: { x, y: turnY },
    threat: ahead.filter((enemy) => Math.abs(enemy.pos.x - x) <= RAIDER_THREAT_DISTANCE).length,
  }));
  const nearer = Math.abs(self.pos.x - lanes[0].point.x) <= Math.abs(self.pos.x - lanes[1].point.x) ? lanes[0] : lanes[1];
  // 待っている間（個性「読み」で hold を出したあと）は、いる位置に近い端を、進んでいた端とみなす
  // （hold の指示には端が入っていないので、端を選び直すと、待つつもりが端を変えてしまうため。#82）
  // 向かっている地点（読みで反対の端へ移る途中に待つときは、hold にも移る先の地点が入っている）
  const intent = view.currentIntent;
  const target = intent?.kind === 'move' || intent?.kind === 'hold' ? intent.point : undefined;
  const current = target
    ? lanes.find((lane) => lane.point.x === target.x)
    : intent?.kind === 'hold' ? nearer : undefined;
  const other = (lane: (typeof lanes)[number]) => (lane === lanes[0] ? lanes[1] : lanes[0]);
  // 一度選んだ側は、反対側の敵が目立って少なくならない限り変えない（行ったり来たりしないため）
  let lane = current ?? (nearer.threat <= other(nearer).threat ? nearer : other(nearer));
  // 曲がり角の高さまで来たら、本陣へ向かう最後の区間なので端を選び直さない
  const pastTurn = (self.pos.y - turnY) * forward >= -RAIDER_TURN_TOLERANCE;
  // 読みで反対の端へ移っている途中（向かう地点が、端の上の、曲がり角でない地点で、まだ端に着いていない）か。
  // 着いたかは端の x で見る（判断の合間に横切る地点を通り過ぎても、着いたとみなせるように）
  const crossing = view.insightRange > 0 && current !== undefined && target !== undefined &&
    target.y !== current.point.y && Math.abs(self.pos.x - target.x) > RAIDER_CROSS_REACHED;
  // 移っている途中は、敵の数で端を変えない（横切り終える前に端が変わると、その場で止まるため）
  if (!(current && pastTurn) && !crossing && lane.threat >= other(lane).threat + RAIDER_SWITCH_MARGIN) lane = other(lane);
  const pushing = dist(self.pos, enemyGoal) <= RAIDER_PUSH_DISTANCE;
  // 個性「読み」: 読みの範囲に見えている敵で、今の端への道と、反対の端へ移る道を比べる（#87）。
  // 本陣の近くで突っ込むときと、曲がり角を過ぎて本陣へ向かう最後の区間（ほかに道がない）では使わない
  if (view.insightRange > 0 && !pushing && !pastTurn) {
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

/** 本陣狙い型の狙いの候補：敵の本陣を目指す。個性「守り」があれば、自軍の本陣に迫る敵を先に止めに戻る */
const RAIDER_AIMS: readonly AimId[] = ['defend', 'raid'];

/** 本陣狙い型：戦場の端のうち敵の少ない側を進み、横から敵の本陣へ回り込む */
const raider: Commander = {
  id: 'raider',
  name: '本陣狙い型',
  description: '戦場の左右の端のうち敵の少ない側を進み、横から敵の本陣を目指す。本陣の近くまでは、敵を見つけると引いて戦いを避ける。個性「読み」があると、通り道の先をふさぐ敵を見て、待ったり反対の端へ移ったりする。',
  traits: ['caution', 'insight', 'protect'],
  aims: RAIDER_AIMS,
  decide: (view) => chooseAim([protectGoal(view), { aim: 'raid', score: AIM_SCORE.base, order: raidAlongEdge(view) }], RAIDER_AIMS),
};

/** 守将型が迎え撃つ、自軍の本陣の中心からの距離 */
const GUARD_RADIUS = 3;
/** 守将型が待つ、自軍の本陣の中心からの距離 */
const GUARD_POST_DISTANCE = 2;
/** 守将型の戻り先を丸める単位（同じ指示が小さな誤差で揺れないようにする） */
const GUARD_POST_ROUNDING = 0.01;

/** 守将型の、狙い「自軍の本陣を守る」での向かい方：本陣の近くにとどまり、本陣に近づいた敵だけを迎え撃つ */
function guardPost(view: BattlefieldView): AimCandidate['order'] {
  const { self, ownGoal } = view;
  const intruder = nearestUnit(self.pos, view.enemies.filter((enemy) => dist(enemy.pos, ownGoal) <= GUARD_RADIUS));
  if (intruder) return { intent: { kind: 'attack', target: intruder.id }, path: [intruder.pos], reaction: 'advance' };
  const distance = dist(self.pos, ownGoal);
  // 戻り先は丸めてあるので、丸めの誤差の分だけ遠くても着いたとみなす
  if (distance <= GUARD_POST_DISTANCE + GUARD_POST_ROUNDING) return { intent: { kind: 'hold' }, path: [], reaction: 'hold' };
  // 本陣へ向かう線の上で、本陣から GUARD_POST_DISTANCE の地点まで戻る
  const round = (value: number) => Math.round(value / GUARD_POST_ROUNDING) * GUARD_POST_ROUNDING;
  const ratio = GUARD_POST_DISTANCE / distance;
  const post = {
    x: round(ownGoal.x + (self.pos.x - ownGoal.x) * ratio),
    y: round(ownGoal.y + (self.pos.y - ownGoal.y) * ratio),
  };
  return { intent: { kind: 'move', point: post }, path: [post], reaction: 'hold' };
}

/**
 * 守将型の狙いの候補：自軍の本陣を守るだけ。個性「守り」があれば、型の迎え撃つ範囲の外から迫る敵も、間に入れるなら止めに行く
 * （守りで足す候補は点数が高いので先に選ぶ。同じ狙いで点数も同じなら、候補の並びで先の守りの候補を選ぶ）
 */
const GUARD_AIMS: readonly AimId[] = ['defend'];

/** 守将型：自軍の本陣の近くにとどまり、本陣に近づいた敵だけを迎え撃つ */
const guard: Commander = {
  id: 'guard',
  name: '守将型',
  description: `自軍の本陣から${GUARD_POST_DISTANCE}マスの範囲にとどまり、本陣から${GUARD_RADIUS}マス以内に入った敵だけを迎え撃つ。`,
  traits: ['protect'],
  aims: GUARD_AIMS,
  decide: (view) => chooseAim([protectGoal(view), { aim: 'defend', score: AIM_SCORE.base, order: guardPost(view) }], GUARD_AIMS),
};

export const COMMANDERS: Readonly<Record<string, Commander>> = Object.freeze({
  [charger.id]: charger,
  [waiter.id]: waiter,
  [raider.id]: raider,
  [guard.id]: guard,
});

/** 個性 id が動きに効く武将の名前（武将の一覧の順） */
export function commanderNamesUsingTrait(id: TraitId): string[] {
  return Object.values(COMMANDERS).filter((commander) => commander.traits?.includes(id)).map((commander) => commander.name);
}
