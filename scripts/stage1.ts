import { runBattle, type BattleSetup, type UnitType } from '../src/core';
// 段階1 は 10 マスの盤面で調べた記録なので、テストと同じ 10 マスの設定で動かす（#203）
import { makeConfig, soloArmy } from '../tests/helpers';
// 前の記録と比べられるよう、ダメージ方式は、そのときの既定「接敵中の全員へ」にする（#211）
const cfg = makeConfig({ damageMode: 'all' });
const duel = (p: UnitType, e: UnitType): BattleSetup => ({
  player: soloArmy([{ id: 'a', type: p, pos: { x: 5, y: 3 }, path: [{ x: 5, y: 10 }] }]),
  enemy: soloArmy([{ id: 'b', type: e, pos: { x: 5, y: 7 }, path: [{ x: 5, y: 0 }] }]),
});
for (const [p, e] of [['spear','spear'],['spear','cavalry']] as [UnitType,UnitType][]) {
  const r = runBattle(duel(p, e), cfg);
  const c = r.events.find(x => x.kind === 'contact')!;
  console.log(p, 'vs', e, r.winner, r.reason, 'contact', c.time.toFixed(2), 'end', r.time.toFixed(2), 'combat', (r.time - c.time).toFixed(2), 'remain', r.remaining);
}
const g = runBattle({
  player: soloArmy([{ id: 'a', type: 'cavalry', pos: { x: 5, y: 3 }, path: [{ x: 5, y: 10 }] }]),
  enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 0, y: 10 }, reaction: 'hold' }]),
}, cfg);
console.log('goal', g.winner, g.reason, g.time.toFixed(3));
