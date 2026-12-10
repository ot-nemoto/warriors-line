import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPreset } from '../src/data/presets';
import { GENERAL_ID } from '../src/data/commanders';
import { makeConfig, runBattle, validateArmy } from '../src/core';
import { COMMANDERS } from '../src/data/commanders';
import {
  armiesFor, defaultPlan, enemyArmyFor, freeDeployPoint, isTrial, loadPlan, newUnitId, normalizePlan, normalizeTraits, setMatchKind,
} from '../src/ui/state';

describe('敵の部隊', () => {
  it('敵はプリセットのまま（プリセットの個性で動く）。プリセット自体は変わらない', () => {
    const plan = defaultPlan();
    const army = enemyArmyFor(plan);
    expect(army).toEqual(getPreset(plan.presetId).army);
    army.units[0].traits = { waiting: 'cue' };
    expect(getPreset(plan.presetId).army.units[0].traits).toBeUndefined();
  });

  it('前の版で敵の部隊に付けた武将（enemyCommanders）は、読み込むときに捨てる', () => {
    const plan = { ...defaultPlan(), enemyCommanders: { standard: { s1: 'waiter' } } };
    expect(normalizePlan(plan)).not.toHaveProperty('enemyCommanders');
  });
});

describe('保存した作戦の読み込み', () => {
  const stubStorage = (items: Record<string, string>) =>
    vi.stubGlobal('localStorage', { getItem: (key: string) => items[key] ?? null, setItem: () => undefined });
  afterEach(() => vi.unstubAllGlobals());

  it('初期状態の部隊は、すべて武将が付き、個性を持たない（敵の本陣へ押し通す）', () => {
    expect(defaultPlan().army.units.every((unit) => unit.commanderId === GENERAL_ID && unit.traits === undefined)).toBe(true);
  });

  it('前の版の作戦（経路・進軍の合図あり、武将なし・今はいない武将）は、経路と合図を外し、武将を付けて読み込む', () => {
    const saved = defaultPlan();
    saved.army.units[0] = { ...saved.army.units[0], path: [{ x: 3, y: 9 }], commanderId: undefined };
    delete saved.army.units[0].commanderId;
    saved.army.units[1] = { ...saved.army.units[1], path: [{ x: 5, y: 9 }], marchStart: { kind: 'time', seconds: 5 }, commanderId: 'nobody' };
    saved.army.units[2] = { ...saved.army.units[2], commanderId: 'waiter' };
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units.every((unit) => unit.path.length === 0 && unit.marchStart === undefined)).toBe(true);
    expect(units.every((unit) => unit.commanderId === GENERAL_ID)).toBe(true);
    expect(units[0].traits).toBeUndefined();
    expect(units[1].traits).toBeUndefined();
    expect(units[2].traits).toEqual({ waiting: 'cue' });
  });

  it('前の版の武将の型は、同じ動きになる個性に読み替える。保存した個性は残し、型の読み替えより優先する', () => {
    const saved = defaultPlan();
    const ids = ['charger', 'waiter', 'raider', 'guard'];
    ids.forEach((commanderId, i) => { saved.army.units[i] = { ...saved.army.units[i], commanderId }; });
    saved.army.units[2].traits = { insight: 'r5' };
    saved.army.units[4] = { ...saved.army.units[4], commanderId: 'raider', traits: { stance: 'push' } };
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units.slice(0, 5).map((unit) => unit.traits)).toEqual([
      undefined,
      { waiting: 'cue' },
      { stance: 'avoid', insight: 'r5' },
      { post: 'base' },
      { stance: 'push' },
    ]);
    expect(units.every((unit) => unit.commanderId === GENERAL_ID)).toBe(true);
  });

  it('前の版で、その型に効かなかった個性（本陣狙い型・守将型の相性・援護）は捨てる。ほかの個性は残す', () => {
    const plan = defaultPlan();
    plan.army.units[0] = { ...plan.army.units[0], commanderId: 'raider', traits: { matchup: 'm3', support: 's3', protect: 'p2', insight: 'r2' } };
    plan.army.units[1] = { ...plan.army.units[1], commanderId: 'guard', traits: { matchup: 'm1', support: 's1' } };
    plan.army.units[2] = { ...plan.army.units[2], commanderId: 'charger', traits: { matchup: 'm2', support: 's2' } };
    const units = normalizePlan(plan).army.units;
    expect(units[0].traits).toEqual({ stance: 'avoid', protect: 'p2', insight: 'r2' });
    expect(units[1].traits).toEqual({ post: 'base' });
    expect(units[2].traits).toEqual({ matchup: 'm2', support: 's2' });
  });

  it('形の崩れた保存した個性があっても、型の読み替えは消えない', () => {
    const plan = defaultPlan();
    plan.army.units[0] = { ...plan.army.units[0], commanderId: 'waiter', traits: { waiting: 'bogus' } as never };
    plan.army.units[1] = { ...plan.army.units[1], commanderId: 'raider', traits: 'broken' as never };
    const units = normalizePlan(plan).army.units;
    expect(units[0].traits).toEqual({ waiting: 'cue' });
    expect(units[1].traits).toEqual({ stance: 'avoid' });
  });

  it('最初の版（v1）の作戦は、配置と兵種を引き継ぎ、武将を付けて読み込む', () => {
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
      { id: 'u1', type: 'spear', pos: { x: 2, y: 1 }, path: [], reaction: 'advance', commanderId: GENERAL_ID },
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

describe('試すモード（#106）', () => {
  const stubStorage = (items: Record<string, string>) =>
    vi.stubGlobal('localStorage', { getItem: (key: string) => items[key] ?? null, setItem: () => undefined });
  afterEach(() => vi.unstubAllGlobals());

  it('初めて試すモードにすると、今の味方の編制と、選んでいる敵プリセットを写して始める。正式な対戦に戻すと、元の作戦で戦う', () => {
    const plan = defaultPlan();
    plan.presetId = 'spread';
    setMatchKind(plan, 'trial');
    expect(isTrial(plan)).toBe(true);
    expect(armiesFor(plan)).toEqual({ player: plan.army, enemy: getPreset('spread').army });
    // 試すモードで部隊を減らしても、正式な対戦の作戦とプリセットは変わらない
    plan.trial!.player.units.splice(1);
    plan.trial!.enemy.units.splice(1);
    expect(plan.army.units).toHaveLength(10);
    expect(getPreset('spread').army.units).toHaveLength(10);
    expect(armiesFor(plan).player.units).toHaveLength(1);
    setMatchKind(plan, 'match');
    expect(isTrial(plan)).toBe(false);
    expect(armiesFor(plan)).toEqual({ player: plan.army, enemy: getPreset('spread').army });
    // もう一度試すモードにすると、前の試すモードの編制のまま
    setMatchKind(plan, 'trial');
    expect(armiesFor(plan).player.units).toHaveLength(1);
  });

  it('対戦に使う編制は写しなので、対戦しても保存した編制は変わらない', () => {
    const plan = defaultPlan();
    setMatchKind(plan, 'trial');
    const armies = armiesFor(plan);
    armies.player.units[0].pos = { x: 0, y: 0 };
    expect(plan.trial!.player.units[0].pos).not.toEqual({ x: 0, y: 0 });
  });

  it('1 対 1 でも対戦できる', () => {
    const plan = defaultPlan();
    setMatchKind(plan, 'trial');
    plan.trial!.player.units.splice(1);
    plan.trial!.enemy.units.splice(1);
    const setup = armiesFor(plan);
    const cfg = makeConfig();
    expect(validateArmy(setup.player, 'player', cfg, COMMANDERS)).toEqual([]);
    expect(validateArmy(setup.enemy, 'enemy', cfg, COMMANDERS)).toEqual([]);
    const result = runBattle(setup, cfg, COMMANDERS);
    expect(result.winner).toBeDefined();
    expect(result.frames.length).toBeGreaterThan(1);
  });

  it('足す部隊の ID は、使われていない一番小さい番号', () => {
    expect(newUnitId({ units: [] })).toBe('u1');
    const units = defaultPlan().army.units;
    expect(newUnitId({ units })).toBe('u11');
    expect(newUnitId({ units: units.filter((unit) => unit.id !== 'u3') })).toBe('u3');
  });

  it('足す部隊の位置は、配置範囲の中で、どの部隊とも重ならない。空きがなければ undefined', () => {
    const cfg = makeConfig();
    expect(freeDeployPoint({ units: [] }, 'player', cfg)).toEqual({ x: 0.5, y: 0.5 });
    expect(freeDeployPoint({ units: [] }, 'enemy', cfg)).toEqual({ x: 0.5, y: 9.5 });
    const army = defaultPlan().army;
    for (const side of ['player', 'enemy'] as const) {
      const units = side === 'player' ? army.units : getPreset('standard').army.units;
      const point = freeDeployPoint({ units }, side, cfg)!;
      const added = { units: [...units, { ...units[0], id: 'new', pos: point }] };
      expect(validateArmy(added, side, cfg, COMMANDERS)).toEqual([]);
    }
    // 配置範囲（10 × 3 マス）を 30 部隊で埋めると、空きはない
    const full = { units: Array.from({ length: 30 }, (_, i) => ({ ...army.units[0], id: `f${i}`, pos: { x: (i % 10) + 0.5, y: Math.floor(i / 10) + 0.5 } })) };
    expect(freeDeployPoint(full, 'player', cfg)).toBeUndefined();
  });

  it('試すモードの編制を保存して読み込める。部隊の形は正式な対戦と同じようにそろえる', () => {
    const plan = defaultPlan();
    setMatchKind(plan, 'trial');
    plan.trial!.enemy.units[0] = { ...plan.trial!.enemy.units[0], path: [{ x: 1, y: 1 }], commanderId: 'waiter', traits: { matchup: 'm1', nothing: 'x' } as never };
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify(plan) });
    const loaded = loadPlan();
    expect(isTrial(loaded)).toBe(true);
    const enemy = loaded.trial!.enemy.units[0];
    expect(enemy.path).toEqual([]);
    expect(enemy.commanderId).toBe(GENERAL_ID);
    expect(enemy.traits).toEqual({ waiting: 'cue', matchup: 'm1' });
  });

  it('形の崩れた試すモードの編制は捨て、正式な対戦の作戦で読み込む', () => {
    const army = defaultPlan().army;
    const broken = [
      null, {}, { player: { units: [] }, enemy: { units: [] } }, { player: army, enemy: { units: [{ id: 'e' }] } },
      // 知らない兵種・同じ軍の中で ID が重なる（#107 のレビュー）
      { player: army, enemy: { units: [{ ...army.units[0], type: 'foo' }] } },
      { player: { units: [army.units[0], { ...army.units[1], id: army.units[0].id }] }, enemy: army },
    ];
    for (const trial of broken) {
      const plan = { ...defaultPlan(), kind: 'trial', trial };
      stubStorage({ 'battle-formation:plan:v2': JSON.stringify(plan) });
      const loaded = loadPlan();
      expect(isTrial(loaded)).toBe(false);
      expect(loaded).not.toHaveProperty('trial');
      expect(loaded).not.toHaveProperty('kind');
      expect(loaded.army.units).toHaveLength(10);
    }
  });

  it('試すモードの編制が残っていても、正式な対戦のままなら、正式な対戦で読み込む', () => {
    const plan = defaultPlan();
    setMatchKind(plan, 'trial');
    setMatchKind(plan, 'match');
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify(plan) });
    const loaded = loadPlan();
    expect(isTrial(loaded)).toBe(false);
    expect(loaded.trial?.player.units).toHaveLength(10);
  });
});
