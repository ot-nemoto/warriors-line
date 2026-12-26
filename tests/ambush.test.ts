import { describe, expect, it } from 'vitest';
import {
  AMBUSH_LIMIT, AMBUSH_WAIT, resolveTraits, runBattle, type ArmySetup, type Operation, type UnitSetup,
} from '../src/core';
import { COMMANDERS, GENERAL_ID, traitInEffect } from '../src/data/commanders';
import { makeConfig, soloArmy } from './helpers';

type Placed = Pick<UnitSetup, 'id' | 'type' | 'pos'> & Partial<UnitSetup>;

/** 役割「待ち伏せ」（#221）。10 マスの盤面で、自軍の本陣は (5, 0)。待ち伏せの範囲は (5, 4) から 4 マス以内。赤は武将を付けず、置いた場所にとどまるか、決まった道を進む */
describe('役割「待ち伏せ」（#221）', () => {
  const cfg = makeConfig();
  const ambush = (id: string, x: number, more: Partial<UnitSetup> = {}): Placed =>
    ({ id, type: 'spear', pos: { x, y: 2 }, commanderId: GENERAL_ID, operation: 'ambush', ...more });
  /** 正面の上から、青の本陣の前まで下りてくる赤（騎馬隊。槍隊に弱い） */
  const invader: Placed = { id: 'i', type: 'cavalry', pos: { x: 5, y: 8 }, path: [{ x: 5, y: 1 }] };
  /** 盤面の奥にとどまる赤 */
  const camper: Placed = { id: 'z', type: 'spear', pos: { x: 9.5, y: 9.5 } };
  const run = (player: Placed[], enemy: Placed[]) => runBattle({ player: soloArmy(player) as ArmySetup, enemy: soloArmy(enemy) as ArmySetup }, cfg, COMMANDERS);
  type Result = ReturnType<typeof run>;
  const sorties = (result: Result) => result.events.flatMap((e) => (e.kind === 'sortie' ? [{ unit: e.unit, time: e.time, ambush: e.ambush }] : []));
  const attackOrder = (result: Result, unit: string) => result.events.find((e) => e.kind === 'order' && e.unit === unit && e.intent.kind === 'attack');
  const unitAt = (result: Result, time: number, id: string) => result.frames.find((f) => Math.abs(f.time - time) < 1e-6)!.units.find((u) => u.id === id)!;

  it('敵が見えるまで、置いた位置で待つ', () => {
    const result = run([ambush('l', 2.5), ambush('r', 7.5)], [invader]);
    const first = attackOrder(result, 'P:l')!;
    expect(first.time).toBeGreaterThan(1);
    expect(unitAt(result, first.time, 'P:l')).toMatchObject({ x: 2.5, y: 2 });
  });

  it('範囲に入った敵に、迎撃の距離（3 マス）より遠くからでも、両側からまとまって攻めかかる。守備は、近づかれるまで出ない', () => {
    const at = (operation: Operation) => {
      const result = run([ambush('l', 2.2, { operation }), ambush('r', 7.8, { operation })], [invader]);
      return (['P:l', 'P:r'] as const).map((id) => {
        const { time } = attackOrder(result, id)!;
        const [self, foe] = [unitAt(result, time, id), unitAt(result, time, 'E:i')];
        return { time, distance: Math.hypot(self.x - foe.x, self.y - foe.y) };
      });
    };
    const [l, r] = at('ambush');
    const [guard] = at('defense');
    expect(l.time).toBe(r.time);
    expect(l.distance).toBeGreaterThan(3);
    expect(guard.distance).toBeLessThanOrEqual(3);
    expect(l.time).toBeLessThan(guard.time);
  });

  it('一度戦ったあと、近くに敵がいないまま 3 秒たつと、待ち伏せの部隊が全員で反撃に出る（守備は残る）', () => {
    const result = run([ambush('l', 3), ambush('r', 7), ambush('g', 0.5, { pos: { x: 0.5, y: 0.5 }, operation: 'defense' })], [invader, camper]);
    const beaten = result.events.find((e) => e.kind === 'destroyed' && e.unit === 'E:i')!;
    expect(sorties(result).map(({ unit, ambush: why }) => `${unit} ${why}`)).toEqual(['P:l counter', 'P:r counter']);
    for (const { time } of sorties(result)) {
      // 倒れた出来事は、そのステップの終わりの時刻で残るので、1 ステップの差を許す
      expect(Math.abs(time - (beaten.time + AMBUSH_WAIT))).toBeLessThanOrEqual(cfg.dt + 1e-6);
    }
    const { time } = sorties(result)[0];
    expect(result.events.some((e) => e.kind === 'order' && e.unit === 'P:l' && e.time === time && e.aim === 'raid')).toBe(true);
    expect(result).toMatchObject({ winner: 'player', reason: 'goal' });
  });

  it('待ち伏せの部隊の近くに敵がいるあいだは、反撃に出ない', () => {
    // 赤の 1 部隊が、l から 4 マス以内・待ち伏せの範囲と迎撃の距離の外にとどまる
    const watcher: Placed = { id: 'w', type: 'spear', pos: { x: 0.5, y: 5.5 } };
    const result = runBattle({ player: soloArmy([ambush('l', 1.5), ambush('r', 7)]) as ArmySetup, enemy: soloArmy([invader, watcher]) as ArmySetup },
      { ...cfg, deployDepth: 7 }, COMMANDERS);
    expect(result.events.some((e) => e.kind === 'destroyed' && e.unit === 'E:i')).toBe(true);
    expect(sorties(result)).toEqual([]);
  });

  it('ほかの役割の味方が離れた所で戦っても、待ち伏せの部隊は、自分たちが戦うまで反撃に出ない（PR #222 のレビュー）', () => {
    // 正面の a が、盤面の奥の camper と先に戦う。待ち伏せの範囲に入る赤はいない
    const attacker: Placed = { id: 'a', type: 'archer', pos: { x: 9.5, y: 3 }, path: [{ x: 9.5, y: 9 }] };
    // もう 1 部隊の赤は、奥の左端にとどまる（camper が倒れても、戦闘が終わらないように）
    const result = run([ambush('l', 2), ambush('r', 4), attacker], [camper, { ...camper, id: 'y', pos: { x: 0.5, y: 9.5 } }]);
    const contact = result.events.find((e) => e.kind === 'contact')!;
    expect(contact).toMatchObject({ a: 'P:a' });
    expect(contact.time + AMBUSH_WAIT).toBeLessThan(AMBUSH_LIMIT - 5);
    expect(sorties(result).map(({ time, ambush: why }) => `${time.toFixed(2)} ${why}`)).toEqual(Array(2).fill(`${AMBUSH_LIMIT.toFixed(2)} limit`));
  });

  it('敵が攻めてこなければ、30 秒で自分から攻めに出る', () => {
    const result = run([ambush('l', 3), ambush('r', 7)], [camper]);
    expect(sorties(result).map(({ unit, ambush: why }) => `${unit} ${why}`)).toEqual(['P:l limit', 'P:r limit']);
    expect(sorties(result)[0].time).toBeCloseTo(AMBUSH_LIMIT, 6);
    expect(unitAt(result, sorties(result)[0].time, 'P:l')).toMatchObject({ x: 3, y: 2 });
    expect(result).toMatchObject({ winner: 'player', reason: 'goal' });
  });

  it('青と赤を入れ替えても、同じ時刻に反撃に出る', () => {
    const y = (value: number) => cfg.fieldSize - value;
    const flip = (units: Placed[]) => units.map((unit) => ({ ...unit, pos: { x: unit.pos.x, y: y(unit.pos.y) }, ...(unit.path && { path: unit.path.map((p) => ({ x: p.x, y: y(p.y) })) }) }));
    const blue = [ambush('l', 3), ambush('r', 7)];
    const red = [invader, camper];
    const forward = run(blue, red);
    const backward = run(flip(red), flip(blue));
    expect(sorties(forward)).toHaveLength(2);
    expect(sorties(backward).map(({ time }) => time)).toEqual(sorties(forward).map(({ time }) => time));
    expect(backward).toMatchObject({ winner: 'enemy', time: forward.time });
  });

  it('個性は、攻めに出る前（守勢）か後（攻勢・本陣）のどちらかで効けば、効くとみなす', () => {
    expect(traitInEffect(resolveTraits({}), 'ambush', 'protect')).toBe(true);
    expect(traitInEffect(resolveTraits({ onSight: 'attack' }), 'ambush', 'onSight')).toBe(false);
    expect(traitInEffect(resolveTraits({ onSight: 'attack', orders: 'disregard' }), 'ambush', 'onSight')).toBe(true);
  });
});
