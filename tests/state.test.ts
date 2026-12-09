import { describe, expect, it } from 'vitest';
import { getPreset } from '../src/data/presets';
import { defaultPlan, dropUnknownCommanders, enemyArmyFor, setEnemyCommander } from '../src/ui/state';

describe('敵の部隊に付ける武将', () => {
  it('武将を付けていなければ、敵はプリセットのまま（プリセットの武将で動く）', () => {
    const plan = defaultPlan();
    expect(enemyArmyFor(plan)).toEqual(getPreset(plan.presetId).army);
  });

  it('付けた武将は、そのプリセットの敵の部隊にだけ加わり、プリセット自体は変わらない', () => {
    const plan = { ...defaultPlan(), presetId: 'standard' };
    setEnemyCommander(plan, ['s1'], 'waiter');
    const army = enemyArmyFor(plan);
    const original = getPreset('standard').army;
    expect(army.units.find((unit) => unit.id === 's1')?.commanderId).toBe('waiter');
    expect(army.units.filter((unit) => unit.id !== 's1')).toEqual(original.units.filter((unit) => unit.id !== 's1'));
    expect(original.units.find((unit) => unit.id === 's1')?.commanderId).toBe('charger');

    plan.presetId = 'dango';
    expect(enemyArmyFor(plan)).toEqual(getPreset('dango').army);
    plan.presetId = 'standard';
    expect(enemyArmyFor(plan).units.find((unit) => unit.id === 's1')?.commanderId).toBe('waiter');
  });

  it('全部隊にまとめて付け、まとめて外してプリセットの武将に戻せる', () => {
    const plan = { ...defaultPlan(), presetId: 'spread' };
    const ids = getPreset('spread').army.units.map((unit) => unit.id);
    setEnemyCommander(plan, ids, 'guard');
    expect(enemyArmyFor(plan).units.every((unit) => unit.commanderId === 'guard')).toBe(true);
    setEnemyCommander(plan, ids, undefined);
    expect(enemyArmyFor(plan)).toEqual(getPreset('spread').army);
    expect(plan.enemyCommanders).toEqual({});
  });

  it('読み込むときに、今はいない武将と、プリセットにない部隊への割り当てを外す', () => {
    const plan = {
      ...defaultPlan(),
      enemyCommanders: {
        standard: { s1: 'charger', s2: 'nobody', zz: 'waiter' },
        dango: { x: 'nobody' },
        unknownPreset: { s1: 'charger' },
      },
    };
    expect(dropUnknownCommanders(plan).enemyCommanders).toEqual({ standard: { s1: 'charger' } });
  });
});
