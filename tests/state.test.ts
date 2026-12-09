import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPreset } from '../src/data/presets';
import { DEFAULT_COMMANDER_ID, defaultPlan, enemyArmyFor, loadPlan, normalizePlan, normalizeTraits, setEnemyCommander } from '../src/ui/state';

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
    expect(normalizePlan(plan).enemyCommanders).toEqual({ standard: { s1: 'charger' } });
  });
});

describe('保存した作戦の読み込み', () => {
  const stubStorage = (items: Record<string, string>) =>
    vi.stubGlobal('localStorage', { getItem: (key: string) => items[key] ?? null, setItem: () => undefined });
  afterEach(() => vi.unstubAllGlobals());

  it('初期状態の部隊は、すべて突撃型の武将が付いている', () => {
    expect(defaultPlan().army.units.every((unit) => unit.commanderId === DEFAULT_COMMANDER_ID)).toBe(true);
  });

  it('前の版の作戦（経路・進軍の合図あり、武将なし・今はいない武将）は、経路と合図を外し、突撃型を付けて読み込む', () => {
    const saved = defaultPlan();
    saved.army.units[0] = { ...saved.army.units[0], path: [{ x: 3, y: 9 }], commanderId: undefined };
    delete saved.army.units[0].commanderId;
    saved.army.units[1] = { ...saved.army.units[1], path: [{ x: 5, y: 9 }], marchStart: { kind: 'time', seconds: 5 }, commanderId: 'nobody' };
    saved.army.units[2] = { ...saved.army.units[2], commanderId: 'waiter' };
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units.every((unit) => unit.path.length === 0 && unit.marchStart === undefined)).toBe(true);
    expect(units[0].commanderId).toBe(DEFAULT_COMMANDER_ID);
    expect(units[1].commanderId).toBe(DEFAULT_COMMANDER_ID);
    expect(units[2].commanderId).toBe('waiter');
  });

  it('最初の版（v1）の作戦は、配置と兵種を引き継ぎ、突撃型を付けて読み込む', () => {
    const legacy = {
      army: {
        units: [{ id: 'u1', type: 'spear', pos: { x: 2, y: 1 } }],
        groups: [{ unitIds: ['u1'], path: [{ x: 4, y: 9 }], reaction: 'hold' }],
      },
      presetId: 'standard',
      damageMode: 'all',
    };
    stubStorage({ 'battle-formation:plan:v1': JSON.stringify(legacy) });
    expect(loadPlan().army.units).toEqual([
      { id: 'u1', type: 'spear', pos: { x: 2, y: 1 }, path: [], reaction: 'advance', commanderId: DEFAULT_COMMANDER_ID },
    ]);
  });

  it('部隊の個性を保存して読み込める。個性のない部隊は個性を持たない（すべて既定の段階）', () => {
    const saved = defaultPlan();
    saved.army.units[0].traits = { caution: 'high', insight: 'r5' };
    saved.army.units[1].traits = { insight: 'r2' };
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units[0].traits).toEqual({ caution: 'high', insight: 'r5' });
    expect(units[1].traits).toEqual({ insight: 'r2' });
    expect(units.slice(2).every((unit) => !('traits' in unit))).toBe(true);
  });

  it('今はない個性・段階や、形の崩れた個性は外し、既定の段階にそろえる', () => {
    const saved = defaultPlan();
    saved.army.units[0].traits = { caution: 'extreme', insight: 'r3', bravery: 'high' } as never;
    saved.army.units[1].traits = { caution: 3 } as never;
    saved.army.units[2].traits = 'high' as never;
    saved.army.units[3].traits = ['high'] as never;
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units[0].traits).toEqual({ insight: 'r3' });
    expect(units.slice(1, 4).every((unit) => !('traits' in unit))).toBe(true);
  });

  it('個性のそろえ方は、継承したプロパティを見ない', () => {
    const inherited = Object.create({ caution: 'high' }) as object;
    expect(normalizeTraits(inherited)).toBeUndefined();
    expect(normalizeTraits({ toString: 'high' })).toBeUndefined();
    expect(normalizeTraits(null)).toBeUndefined();
  });

  it('前の版の「読み」の段階（様子を見る・先を読む）は、既定の段階（なし）にそろえる', () => {
    const saved = defaultPlan();
    saved.army.units[0].traits = { caution: 'low', insight: 'watch' } as never;
    saved.army.units[1].traits = { insight: 'foresee' } as never;
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units[0].traits).toEqual({ caution: 'low' });
    expect('traits' in units[1]).toBe(false);
  });
});
