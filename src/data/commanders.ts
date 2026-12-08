import { nearestUnit, type BattlefieldView, type Commander, type UnitOrder } from '../core/commander';
import { dist } from '../core/geometry';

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

/** 待機型：味方の接敵か、敵の接近まで動かない */
const waiter: Commander = {
  id: 'waiter',
  name: '待機型',
  description: `味方のだれかが接敵するか、敵が${WAITER_ALERT_DISTANCE}マスまで近づくまでその場で待ち、そのあとは突撃型と同じに動く。`,
  decide(view) {
    // 一度動き出したら、きっかけ（接敵した味方や近づいた敵）が消えても待機に戻らない。
    if (view.currentIntent && view.currentIntent.kind !== 'hold') return charge(view);
    const allyContacted = view.self.contacted || view.allies.some((ally) => ally.contacted);
    const enemyNear = view.enemies.some((enemy) => dist(view.self.pos, enemy.pos) <= WAITER_ALERT_DISTANCE);
    if (allyContacted || enemyNear) return charge(view);
    return { intent: { kind: 'hold' }, path: [], reaction: 'hold' };
  },
};

export const COMMANDERS: Readonly<Record<string, Commander>> = Object.freeze({
  [charger.id]: charger,
  [waiter.id]: waiter,
});
