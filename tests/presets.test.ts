import { describe, expect, it } from 'vitest';
import { makeConfig, validateArmyForMatch } from '../src/core';
import { COMMANDERS } from '../src/data/commanders';
import { mirrorArmy, PRESETS } from '../src/data/presets';

describe('敵プリセット', () => {
  it.each(PRESETS.map((p) => [p.name, p] as const))('%s は規定どおり（10部隊・配置範囲内・重なりなし）', (_, p) => {
    const cfg = makeConfig();
    expect(validateArmyForMatch(p.army, 'enemy', cfg, COMMANDERS)).toEqual([]);
    expect(validateArmyForMatch(mirrorArmy(p.army), 'player', cfg, COMMANDERS)).toEqual([]);
  });
  it('標準型は槍4・騎馬3・弓3', () => {
    const s = PRESETS.find((p) => p.id === 'standard')!;
    const count = (t: string) => s.army.units.filter((u) => u.type === t).length;
    expect([count('spear'), count('cavalry'), count('archer')]).toEqual([4, 3, 3]);
  });
  it.each(PRESETS.map((p) => [p.name, p] as const))('%s は全部隊に今いる武将が付き、経路を持たない', (_, p) => {
    for (const unit of p.army.units) {
      expect(COMMANDERS[unit.commanderId ?? ''], unit.id).toBeDefined();
      expect(unit.path, unit.id).toEqual([]);
      expect(unit.marchStart, unit.id).toBeUndefined();
    }
  });
  it('各プリセットの武将の割り当ては、説明どおり', () => {
    const assigned = (id: string) => Object.fromEntries(PRESETS.find((p) => p.id === id)!.army.units.map((u) => [u.id, u.commanderId]));
    expect(assigned('standard')).toEqual({
      s1: 'charger', s2: 'charger', s3: 'charger', s4: 'charger', c1: 'charger', a1: 'charger', c2: 'charger',
      c3: 'guard', a2: 'guard', a3: 'guard',
    });
    expect(Object.values(assigned('dango')).every((c) => c === 'charger')).toBe(true);
    expect(assigned('spread')).toEqual({
      l1: 'raider', l2: 'raider', l3: 'raider', r1: 'raider', r2: 'raider', r3: 'raider',
      m1: 'charger', m2: 'charger', m3: 'charger', m4: 'charger',
    });
  });
});
