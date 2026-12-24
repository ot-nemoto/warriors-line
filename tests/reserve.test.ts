import { describe, expect, it } from 'vitest';
import { RESERVE_WAIT, resolveTraits, runBattle, type ArmySetup, type Operation, type UnitSetup } from '../src/core';
import { COMMANDERS, GENERAL_ID, traitInEffect } from '../src/data/commanders';
import { makeConfig, soloArmy } from './helpers';

type Placed = Pick<UnitSetup, 'id' | 'type' | 'pos'> & Partial<UnitSetup>;

/** 役割「予備」（#216）。10 マスの盤面で、青の予備が攻めに出るかを見る。赤は武将を付けず、置いた場所にとどまるか、決まった道を進む */
describe('役割「予備」（#216）', () => {
  const cfg = makeConfig();
  const reserve = (id: string, x: number, more: Partial<UnitSetup> = {}): Placed =>
    ({ id, type: 'spear', pos: { x, y: 0.5 }, commanderId: GENERAL_ID, operation: 'reserve', ...more });
  // 青の攻め手（弓隊）は、正面の赤（騎馬隊。弓隊に強い）に倒される
  const attacker: Placed = { id: 'a', type: 'archer', pos: { x: 5, y: 3 }, commanderId: GENERAL_ID };
  const killer: Placed = { id: 'k', type: 'cavalry', pos: { x: 5, y: 7 } };
  const run = (player: Placed[], enemy: Placed[]) => runBattle({ player: soloArmy(player) as ArmySetup, enemy: soloArmy(enemy) as ArmySetup }, cfg, COMMANDERS);
  const sorties = (result: ReturnType<typeof run>) => result.events.flatMap((e) => (e.kind === 'sortie' ? [{ unit: e.unit, time: e.time }] : []));

  it('攻める部隊が全部倒れ、だれにも敵が見えないまま 3 秒たつと、予備が全員で攻めに出る', () => {
    const result = run([attacker, reserve('r1', 1.5), reserve('r2', 8.5)], [killer]);
    const lost = result.events.find((e) => e.kind === 'destroyed' && e.unit === 'P:a')!;
    expect(sorties(result).map(({ unit }) => unit)).toEqual(['P:r1', 'P:r2']);
    for (const { time } of sorties(result)) {
      // 倒れた出来事は、そのステップの終わりの時刻で残るので、1 ステップの差を許す
      expect(Math.abs(time - (lost.time + RESERVE_WAIT))).toBeLessThanOrEqual(cfg.dt + 1e-6);
    }
    // 出た時刻に、武将が敵の本陣を目指す指示に変える
    const { time } = sorties(result)[0];
    expect(result.events.some((e) => e.kind === 'order' && e.unit === 'P:r1' && e.time === time && e.aim === 'raid')).toBe(true);
    expect(result).toMatchObject({ winner: 'player', reason: 'goal' });
  });

  it('守備の部隊は、同じ場面でも攻めに出ない（混ざっていれば、予備だけが出る）', () => {
    const guard = reserve('g', 1.5, { operation: 'defense' });
    const none = run([attacker, guard, reserve('g2', 8.5, { operation: 'defense' })], [killer]);
    expect(sorties(none)).toEqual([]);
    expect(none.reason).toBe('timeout');
    expect(sorties(run([attacker, guard, reserve('r', 8.5)], [killer])).map(({ unit }) => unit)).toEqual(['P:r']);
  });

  it('攻めに出るまでは、守備とまったく同じに動く', () => {
    const invader: Placed = { id: 'i', type: 'spear', pos: { x: 1.5, y: 8 }, path: [{ x: 1.5, y: 1 }] };
    const until = (operation: Operation) => {
      const result = run([attacker, reserve('r1', 1.5, { operation }), reserve('r2', 8.5, { operation })], [killer, invader]);
      const end = sorties(result)[0]?.time ?? Infinity;
      return { result, end };
    };
    const held = until('reserve');
    const guard = until('defense');
    expect(Number.isFinite(held.end)).toBe(true);
    const before = ({ result }: typeof held) => result.frames.filter((f) => f.time <= held.end + 1e-6);
    expect(before(held).length).toBeGreaterThan(100);
    expect(before(held)).toEqual(before(guard));
  });

  it('攻める部隊が残っているあいだは、攻めに出ない', () => {
    // 攻め手は武将なしでとどまり、倒されない
    expect(sorties(run([{ ...attacker, commanderId: undefined, pos: { x: 9.5, y: 2 } }, reserve('r', 1.5)], [killer]))).toEqual([]);
  });

  it('残った部隊のだれかに敵が見えているあいだは、攻めに出ない', () => {
    // 赤の 1 部隊が、r1 の索敵範囲（3.5 マス）の中・迎え撃つ距離（3 マス）の外にとどまる
    const watcher: Placed = { id: 'w', type: 'spear', pos: { x: 1.5, y: 3.8 } };
    const near = { ...cfg, deployDepth: 7 };
    const result = runBattle({ player: soloArmy([attacker, reserve('r1', 1.5), reserve('r2', 8.5)]), enemy: soloArmy([killer, watcher]) }, near, COMMANDERS);
    expect(result.events.some((e) => e.kind === 'destroyed' && e.unit === 'P:a')).toBe(true);
    expect(sorties(result)).toEqual([]);
  });

  it('初めから攻める部隊がいない軍の予備は、攻めに出ない', () => {
    const result = run([reserve('r1', 1.5), reserve('r2', 8.5)], [killer]);
    expect(sorties(result)).toEqual([]);
    expect(result.reason).toBe('timeout');
  });

  it('青と赤を入れ替えても、同じ時刻に攻めに出る', () => {
    const flip = (units: Placed[]) => units.map((unit) => ({ ...unit, pos: { x: unit.pos.x, y: cfg.fieldSize - unit.pos.y } }));
    const blue = [attacker, reserve('r1', 1.5), reserve('r2', 8.5)];
    const forward = run(blue, [killer]);
    const backward = run(flip([killer]), flip(blue));
    expect(sorties(backward).map(({ time }) => time)).toEqual(sorties(forward).map(({ time }) => time));
    expect(backward).toMatchObject({ winner: 'enemy', reason: 'goal', time: forward.time });
  });

  it('個性は、攻めに出る前（守勢）か後（攻勢・すり抜け）のどちらかで効けば、効くとみなす', () => {
    expect(traitInEffect(resolveTraits({}), 'reserve', 'protect')).toBe(true);
    expect(traitInEffect(resolveTraits({ onSight: 'attack' }), 'reserve', 'onSight')).toBe(false);
    expect(traitInEffect(resolveTraits({ onSight: 'attack', orders: 'disregard' }), 'reserve', 'onSight')).toBe(true);
  });
});
