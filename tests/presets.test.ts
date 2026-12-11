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
  it('各プリセットの個性と作戦の割り当ては、説明どおり', () => {
    const assigned = (id: string) => Object.fromEntries(PRESETS.find((p) => p.id === id)!.army.units.map((u) => [u.id, u.traits]));
    const operations = (id: string) => Object.fromEntries(PRESETS.find((p) => p.id === id)!.army.units.map((u) => [u.id, u.operation]));
    const AVOID = { stance: 'avoid' };
    expect(Object.values(assigned('standard')).every((traits) => traits === undefined)).toBe(true);
    // 標準型の本陣前の 3 部隊は守勢、ほかは攻勢（指定なし）
    expect(operations('standard')).toEqual({
      s1: undefined, s2: undefined, s3: undefined, s4: undefined, c1: undefined, a1: undefined, c2: undefined,
      c3: 'defense', a2: 'defense', a3: 'defense',
    });
    for (const id of ['dango', 'spread']) expect(Object.values(operations(id)).every((operation) => operation === undefined)).toBe(true);
    expect(Object.values(assigned('dango')).every((traits) => traits === undefined)).toBe(true);
    expect(assigned('spread')).toEqual({
      l1: AVOID, l2: AVOID, l3: AVOID, r1: AVOID, r2: AVOID, r3: AVOID,
      m1: undefined, m2: undefined, m3: undefined, m4: undefined,
    });
  });
});
