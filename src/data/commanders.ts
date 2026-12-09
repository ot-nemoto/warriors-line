import { nearestUnit, type BattlefieldView, type Commander, type UnitOrder, type UnitView } from '../core/commander';
import { dist } from '../core/geometry';
import type { TraitId } from '../core/traits';
import type { Vec } from '../core/types';

/** 一番近い敵へ、いなければ敵の本陣へまっすぐ向かう */
function charge(view: BattlefieldView): UnitOrder {
  const enemy = nearestUnit(view.self.pos, view.enemies);
  if (!enemy) return { intent: { kind: 'goal' }, path: [view.enemyGoal], reaction: 'advance' };
  return { intent: { kind: 'attack', target: enemy.id }, path: [enemy.pos], reaction: 'advance' };
}

/** 突撃型：開戦から一番近い敵へ向かう */
const charger: Commander = {
  id: 'charger',
  name: '突撃型',
  description: '開戦からすぐに一番近い敵へ向かい、敵がいなければ敵の本陣を目指す。',
  decide: charge,
};

/** 待機型が動き出す、敵との中心間の距離 */
const WAITER_ALERT_DISTANCE = 3;
/** 待機型が、きっかけがなくても動き出す開戦からの秒数（待機型どうしでも戦いが始まるように） */
export const WAITER_PATIENCE = 30;

/** 待機型：味方の接敵か、敵の接近まで動かない。それもないまま一定の時間がたったら動き出す */
const waiter: Commander = {
  id: 'waiter',
  name: '待機型',
  description: `味方のだれかが接敵するか、敵が${WAITER_ALERT_DISTANCE}マスまで近づくまでその場で待ち、そのあとは突撃型と同じに動く。どちらも起きなくても、開戦から${WAITER_PATIENCE}秒たったら動き出す。`,
  decide(view) {
    // 一度動き出したら、きっかけ（接敵した味方や近づいた敵）が消えても待機に戻らない。
    if (view.currentIntent && view.currentIntent.kind !== 'hold') return charge(view);
    const allyContacted = view.self.contacted || view.allies.some((ally) => ally.contacted);
    const enemyNear = view.enemies.some((enemy) => dist(view.self.pos, enemy.pos) <= WAITER_ALERT_DISTANCE);
    const waitedEnough = view.time >= WAITER_PATIENCE;
    if (allyContacted || enemyNear || waitedEnough) return charge(view);
    return { intent: { kind: 'hold' }, path: [], reaction: 'hold' };
  },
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

/** 読みのある本陣狙い型が、通り道の先をふさがれたとみなす、敵との中心間の距離（索敵範囲＋この距離） */
const RAIDER_BLOCK_MARGIN = 1;

/**
 * 通り道の先をふさいでいる敵。自分から向かう地点への線の近く（索敵範囲以内）で、
 * 前方の、索敵範囲＋RAIDER_BLOCK_MARGIN 以内にいる敵のうち、一番近いもの
 */
function blockingEnemy(view: BattlefieldView, toward: Vec): UnitView | undefined {
  const { self } = view;
  const dx = toward.x - self.pos.x;
  const dy = toward.y - self.pos.y;
  const length = Math.hypot(dx, dy);
  if (length <= 0) return undefined;
  const reach = view.sightRadius + RAIDER_BLOCK_MARGIN;
  const blockers = view.enemies.filter((enemy) => {
    const ex = enemy.pos.x - self.pos.x;
    const ey = enemy.pos.y - self.pos.y;
    const along = (ex * dx + ey * dy) / length;
    const across = Math.abs(ex * dy - ey * dx) / length;
    return along > 0 && across <= view.sightRadius && dist(self.pos, enemy.pos) <= reach;
  });
  return nearestUnit(self.pos, blockers);
}

/** 本陣狙い型：戦場の端のうち敵の少ない側を進み、横から敵の本陣へ回り込む */
const raider: Commander = {
  id: 'raider',
  name: '本陣狙い型',
  description: '戦場の左右の端のうち敵の少ない側を進み、横から敵の本陣を目指す。本陣の近くまでは、敵を見つけると引いて戦いを避ける。個性「読み」があると、通り道の先をふさぐ敵を見て、待ったり反対の端へ移ったりする。',
  traits: ['caution', 'insight'],
  decide(view) {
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
    const current = view.currentIntent?.kind === 'move'
      ? lanes.find((lane) => lane.point.x === (view.currentIntent as { point: Vec }).point.x)
      : view.currentIntent?.kind === 'hold' ? nearer : undefined;
    const other = (lane: (typeof lanes)[number]) => (lane === lanes[0] ? lanes[1] : lanes[0]);
    // 一度選んだ側は、反対側の敵が目立って少なくならない限り変えない（行ったり来たりしないため）
    let lane = current ?? (nearer.threat <= other(nearer).threat ? nearer : other(nearer));
    // 曲がり角の高さまで来たら、本陣へ向かう最後の区間なので端を選び直さない
    const pastTurn = (self.pos.y - turnY) * forward >= -RAIDER_TURN_TOLERANCE;
    if (!(current && pastTurn) && lane.threat >= other(lane).threat + RAIDER_SWITCH_MARGIN) lane = other(lane);
    const pushing = dist(self.pos, enemyGoal) <= RAIDER_PUSH_DISTANCE;
    // 個性「読み」: 通り道の先をふさぐ敵を見て、待つか反対の端へ移る（#82）。本陣の近くで突っ込むときは使わない
    const insight = view.traits.insight;
    if (insight !== 'none' && !pushing) {
      // 曲がり角を過ぎても、端に着くまでは端へ向かう（経路の最初の点）
      const atLane = Math.abs(self.pos.x - lane.point.x) <= RAIDER_TURN_TOLERANCE;
      const toward = pastTurn && atLane ? enemyGoal : lane.point;
      const blocker = blockingEnemy(view, toward);
      if (blocker) {
        const switchable = insight === 'foresee' && !blocker.engaged && !pastTurn && other(lane).threat < lane.threat;
        if (switchable) lane = other(lane);
        else return { intent: { kind: 'hold' }, path: [], reaction: 'retreat' };
      }
    }
    return { intent: { kind: 'move', point: lane.point }, path: [lane.point, enemyGoal], reaction: pushing ? 'advance' : 'retreat' };
  },
};

/** 守将型が迎え撃つ、自軍の本陣の中心からの距離 */
const GUARD_RADIUS = 3;
/** 守将型が待つ、自軍の本陣の中心からの距離 */
const GUARD_POST_DISTANCE = 2;
/** 守将型の戻り先を丸める単位（同じ指示が小さな誤差で揺れないようにする） */
const GUARD_POST_ROUNDING = 0.01;

/** 守将型：自軍の本陣の近くにとどまり、本陣に近づいた敵だけを迎え撃つ */
const guard: Commander = {
  id: 'guard',
  name: '守将型',
  description: `自軍の本陣から${GUARD_POST_DISTANCE}マスの範囲にとどまり、本陣から${GUARD_RADIUS}マス以内に入った敵だけを迎え撃つ。`,
  decide(view) {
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
  },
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
