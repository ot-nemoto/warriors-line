import { afterEach, describe, expect, it, vi } from 'vitest';
import { fitArmy, fitPos, getPreset, mirrorArmy, PRESET_FIELD_SIZE, PRESETS } from '../src/data/presets';
import { GENERAL_ID } from '../src/data/commanders';
import { makeConfig, resolveTraits, runBattle, validateArmy } from '../src/core';
import { COMMANDERS } from '../src/data/commanders';
import {
  armiesFor, configFor, defaultPlan, freeDeployPoint, loadFieldLines, loadPlan, newUnitId, normalizePlan, normalizeTraits, parsePlan, presetArmy, serializePlan, withTrait,
} from '../src/ui/state';

describe('敵の部隊', () => {
  it('初期状態の赤は、最初のプリセットの写し。写しを変えても、プリセット自体は変わらない', () => {
    const plan = defaultPlan();
    expect(plan.enemy).toEqual(fitArmy(getPreset(plan.presetId).army, PRESET_FIELD_SIZE, makeConfig().fieldSize));
    plan.enemy.units[0].traits = { support: 'near' };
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

  it('初期状態の部隊は、すべて武将が付き、個性を持たない（すべて既定の段階）', () => {
    expect(defaultPlan().army.units.every((unit) => unit.commanderId === GENERAL_ID && unit.traits === undefined)).toBe(true);
  });

  it('前の版の作戦（経路・進軍の合図あり、武将なし・今はいない武将）は、経路と合図を外し、武将を付けて読み込む', () => {
    const saved = defaultPlan();
    saved.army.units[0] = { ...saved.army.units[0], path: [{ x: 3, y: 9 }], commanderId: undefined };
    delete saved.army.units[0].commanderId;
    saved.army.units[1] = { ...saved.army.units[1], path: [{ x: 5, y: 9 }], marchStart: { kind: 'time', seconds: 5 }, commanderId: 'nobody' };
    saved.army.units[2] = { ...saved.army.units[2], commanderId: 'waiter' };
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units.every((unit) => unit.path.length === 0 && unit.marchStart === undefined)).toBe(true);
    expect(units.every((unit) => unit.commanderId === GENERAL_ID)).toBe(true);
    expect(units[0].traits).toBeUndefined();
    expect(units[1].traits).toBeUndefined();
    // 待機型は、個性「待ち」を削除した（#142）ので、個性なしになる
    expect(units[2].traits).toBeUndefined();
  });

  it('前の版の武将の型は、同じ動きになる個性・作戦に読み替える。保存した個性は残す（待機型・本陣狙い型の個性「待ち」「戦い方」は削除したので付けない。#142）', () => {
    const saved = defaultPlan();
    const ids = ['charger', 'waiter', 'raider', 'guard'];
    ids.forEach((commanderId, i) => { saved.army.units[i] = { ...saved.army.units[i], commanderId }; });
    saved.army.units[2].traits = { sight: 'r5' };
    saved.army.units[4] = { ...saved.army.units[4], commanderId: 'raider', traits: { stance: 'push', protect: 'early' } as never };
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units.slice(0, 5).map((unit) => unit.traits)).toEqual([
      undefined,
      undefined,
      { sight: 'r5' },
      undefined,
      { protect: 'early' },
    ]);
    // 守将型は、作戦「守勢」にする（#126）
    expect(units.slice(0, 5).map((unit) => unit.operation)).toEqual([undefined, undefined, undefined, 'defense', undefined]);
    expect(units.every((unit) => unit.commanderId === GENERAL_ID)).toBe(true);
  });

  it('前の版で、その型に効かなかった個性（本陣狙い型・守将型の援護）は捨てる。ほかの個性は残す。前の版の援護の段階（1〜3）は捨てて既定にする（#174）。削除した相性は捨てる（#142）', () => {
    const plan = defaultPlan();
    plan.army.units[0] = { ...plan.army.units[0], commanderId: 'raider', traits: { matchup: 'm3', support: 's3', protect: 'early', sight: 'r2' } as never };
    plan.army.units[1] = { ...plan.army.units[1], commanderId: 'guard', traits: { matchup: 'm1', support: 's1' } as never };
    plan.army.units[2] = { ...plan.army.units[2], commanderId: 'charger', traits: { matchup: 'm2', support: 's2' } as never };
    const units = normalizePlan(plan).army.units;
    expect(units[0].traits).toEqual({ protect: 'early', sight: 'r2' });
    expect('traits' in units[1]).toBe(false);
    expect(units[1].operation).toBe('defense');
    expect('traits' in units[2]).toBe(false);
  });

  it('形の崩れた保存した個性があっても、型の読み替えは消えない', () => {
    const plan = defaultPlan();
    plan.army.units[0] = { ...plan.army.units[0], commanderId: 'guard', traits: { protect: 'bogus' } as never };
    plan.army.units[1] = { ...plan.army.units[1], commanderId: 'guard', traits: 'broken' as never };
    const units = normalizePlan(plan).army.units;
    for (const unit of units.slice(0, 2)) {
      expect('traits' in unit).toBe(false);
      expect(unit.operation).toBe('defense');
    }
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
      // 位置は、10 マスの盤面から 15 マスの盤面へ移す（#203）
      { id: 'u1', type: 'spear', pos: { x: 3, y: 1 }, path: [], reaction: 'advance', commanderId: GENERAL_ID },
    ]);
  });

  it('前の版（v2）の作戦は、部隊の位置を 10 マスの盤面から 15 マスの盤面へ移して読み込む。新しい版（v3）があれば、そちらを読む（#203）', () => {
    const cfg = makeConfig();
    const army = { units: [{ id: 'p', type: 'spear', pos: { x: 2, y: 1 }, path: [], reaction: 'advance', commanderId: GENERAL_ID }] };
    const enemy = { units: [{ id: 'e', type: 'archer', pos: { x: 8, y: 9.5 }, path: [], reaction: 'advance', commanderId: GENERAL_ID }] };
    const saved = { army, enemy, presetId: 'standard', damageMode: 'all' };
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify(saved) });
    const loaded = loadPlan();
    expect(loaded.army.units[0].pos).toEqual({ x: 3, y: 1 });
    expect(loaded.enemy.units[0].pos).toEqual({ x: 12, y: 14.5 });
    expect(validateArmy(loaded.army, 'player', cfg, COMMANDERS)).toEqual([]);
    expect(validateArmy(loaded.enemy, 'enemy', cfg, COMMANDERS)).toEqual([]);
    // 赤の編制がなければ、選んでいたプリセットの写し（15 マスの盤面）にする
    stubStorage({ 'battle-formation:plan:v2': JSON.stringify({ ...saved, enemy: undefined }) });
    expect(loadPlan().enemy).toEqual(presetArmy('standard', 'enemy'));
    stubStorage({
      'battle-formation:plan:v2': JSON.stringify(saved),
      'battle-formation:plan:v3': JSON.stringify({ ...saved, army: { units: [{ ...army.units[0], pos: { x: 7, y: 2 } }] } }),
    });
    expect(loadPlan().army.units[0].pos).toEqual({ x: 7, y: 2 });
  });

  it('部隊の個性を保存して読み込める。個性のない部隊は個性を持たない（すべて既定の段階）', () => {
    const saved = defaultPlan();
    saved.army.units[0].traits = { support: 'efficient', sight: 'r5' };
    saved.army.units[1].traits = { sight: 'r2' };
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units[0].traits).toEqual({ support: 'efficient', sight: 'r5' });
    expect(units[1].traits).toEqual({ sight: 'r2' });
    expect(units.slice(2).every((unit) => !('traits' in unit))).toBe(true);
  });

  it('削除した個性（相性・戦い方・待ち・慎重さ）は読み込むときに捨て、ほかの個性は残す（#142）', () => {
    expect(normalizeTraits({ matchup: 'm3', stance: 'avoid', waiting: 'cue', caution: 'high', sight: 'r4', support: 'near' }))
      .toEqual({ sight: 'r4', support: 'near' });
    expect(normalizeTraits({ stance: 'avoid', waiting: 'cue' })).toBeUndefined();
  });

  it('前の版の個性「到達後」は捨て、段階が「誘い出し」なら索敵時の誘引に読み替える（#170）', () => {
    // 索敵時の誘引は、指示が「軽視」の部隊にだけ効くので（#172）、指示を「軽視」にする
    expect(normalizeTraits({ afterArrival: 'lure', sight: 'r3' })).toEqual({ sight: 'r3', orders: 'disregard', onSight: 'lure' });
    // 索敵時を指定していれば、そのまま
    expect(normalizeTraits({ afterArrival: 'lure', onSight: 'attack' })).toEqual({ orders: 'disregard', onSight: 'attack' });
    expect(normalizeTraits({ afterArrival: 'attack' })).toBeUndefined();
    expect(normalizeTraits({ afterArrival: 'rush', sight: 'r3' })).toEqual({ sight: 'r3' });
  });

  it('前の版の索敵時「目標優先」は捨てて既定（忠実・直進）にし、索敵時のほかの段階は、指示を「軽視」にして今までどおり動かす（#172）', () => {
    expect(normalizeTraits({ onSight: 'objective', sight: 'r3' })).toEqual({ sight: 'r3' });
    expect(normalizeTraits({ onSight: 'objective' })).toBeUndefined();
    for (const level of ['attack', 'favorable', 'even', 'stop', 'lure'] as const) {
      expect(normalizeTraits({ onSight: level }), level).toEqual({ orders: 'disregard', onSight: level });
    }
    // 指示を指定していれば、そのまま（今の版で保存したもの）
    expect(normalizeTraits({ orders: 'faithful', onSight: 'even' })).toEqual({ orders: 'faithful', onSight: 'even' });
    expect(normalizeTraits({ orders: 'disregard', onSight: 'objective' })).toEqual({ orders: 'disregard' });
    // 索敵時を指定していない部隊（前の版の既定の目標優先）は、今の既定の指示は忠実のまま
    expect(normalizeTraits({ sight: 'r3' })).toEqual({ sight: 'r3' });
    // 今はない段階の索敵時は、既定の段階にそろえるだけ（指示は足さない）
    expect(normalizeTraits({ onSight: 'rush', sight: 'r3' })).toEqual({ sight: 'r3' });
  });

  it('今の版の設定画面で索敵時を選ぶと、指示の既定の段階も保存し、読み込み直しても指示は忠実のまま（PR #173 のレビュー）', () => {
    expect(withTrait(undefined, 'onSight', 'attack')).toEqual({ orders: 'faithful', onSight: 'attack' });
    expect(normalizeTraits(withTrait({ sight: 'r3' }, 'onSight', 'even'))).toEqual({ sight: 'r3', orders: 'faithful', onSight: 'even' });
    // 指示を選んであれば、そのまま
    expect(withTrait({ orders: 'disregard' }, 'onSight', 'lure')).toEqual({ orders: 'disregard', onSight: 'lure' });
    // ほかの個性は、押した個性だけを持たせる
    expect(withTrait({ sight: 'r3' }, 'support', 'near')).toEqual({ sight: 'r3', support: 'near' });
  });

  it('今はない個性・段階や、形の崩れた個性は外し、既定の段階にそろえる', () => {
    const saved = defaultPlan();
    saved.army.units[0].traits = { caution: 'extreme', sight: 'r3', bravery: 'high' } as never;
    saved.army.units[1].traits = { caution: 3 } as never;
    saved.army.units[2].traits = 'high' as never;
    saved.army.units[3].traits = ['high'] as never;
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units[0].traits).toEqual({ sight: 'r3' });
    expect(units.slice(1, 4).every((unit) => !('traits' in unit))).toBe(true);
  });

  it('個性のそろえ方は、継承したプロパティを見ない', () => {
    const inherited = Object.create({ caution: 'high' }) as object;
    expect(normalizeTraits(inherited)).toBeUndefined();
    expect(normalizeTraits({ toString: 'high' })).toBeUndefined();
    expect(normalizeTraits(null)).toBeUndefined();
  });

  it('前の版の援護の段階は、なし・救援・1〜3 を捨てて既定（一番危険）にし、加勢は一番効率に読み替える。今の段階はそのまま残す（#174）', () => {
    for (const level of ['none', 'rescue', 's1', 's2', 's3']) {
      expect(normalizeTraits({ support: level, sight: 'r3' }), level).toEqual({ sight: 'r3' });
      expect(normalizeTraits({ support: level }), level).toBeUndefined();
    }
    expect(normalizeTraits({ support: 'reinforce', sight: 'r3' })).toEqual({ support: 'efficient', sight: 'r3' });
    for (const level of ['near', 'danger', 'efficient']) expect(normalizeTraits({ support: level }), level).toEqual({ support: level });
    expect(normalizeTraits({ support: 's4' })).toBeUndefined();
  });

  it('前の版の個性「読み」は、個性「索敵」に読み替える。段階（1〜5）は引き継ぎ、今はない段階（なし）は既定の段階にそろえる', () => {
    const saved = defaultPlan();
    saved.army.units[0].traits = { support: 'near', insight: 'r4' } as never;
    saved.army.units[1].traits = { insight: 'none' } as never;
    // 索敵の指定もあれば、そちらを使う
    saved.army.units[2].traits = { insight: 'r5', sight: 'r1' } as never;
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units[0].traits).toEqual({ support: 'near', sight: 'r4' });
    expect('traits' in units[1]).toBe(false);
    expect(units[2].traits).toEqual({ sight: 'r1' });
  });

  it('前の版の個性「持ち場」が「本陣の前」の部隊は作戦「守勢」にし、前の版の守りの段階（1〜3・迎撃）は既定の段階にそろえる', () => {
    const saved = defaultPlan();
    saved.army.units[0].traits = { post: 'base', protect: 'p3' } as never;
    saved.army.units[1].traits = { post: 'front', protect: 'intercept', sight: 'r5' } as never;
    // 保存した作戦があれば、そちらを使う
    saved.army.units[2] = { ...saved.army.units[2], operation: 'offense', traits: { post: 'base' } as never };
    saved.army.units[3] = { ...saved.army.units[3], operation: 'defense', traits: { protect: 'early' } };
    saved.army.units[4] = { ...saved.army.units[4], operation: 'bogus' as never };
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units.slice(0, 5).map((unit) => [unit.operation, unit.traits])).toEqual([
      ['defense', undefined],
      [undefined, { sight: 'r5' }],
      [undefined, undefined],
      ['defense', { protect: 'early' }],
      [undefined, undefined],
    ]);
  });

  it('前の版の迎撃の段階「見えたらすぐ」（sighted）は、今の段階にないので、既定の段階（標準）にそろえる（#133）', () => {
    const saved = defaultPlan();
    saved.army.units[0] = { ...saved.army.units[0], operation: 'defense', traits: { protect: 'sighted', sight: 'r4' } as never };
    saved.army.units[1] = { ...saved.army.units[1], operation: 'defense', traits: { protect: 'sighted' } as never };
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units[0].traits).toEqual({ sight: 'r4' });
    expect('traits' in units[1]).toBe(false);
    expect(resolveTraits(units[1].traits).protect).toBe('normal');
  });

  it('前の版の「読み」の段階（様子を見る・先を読む）は、既定の段階にそろえる', () => {
    const saved = defaultPlan();
    saved.army.units[0].traits = { support: 'efficient', insight: 'watch' } as never;
    saved.army.units[1].traits = { insight: 'foresee' } as never;
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units[0].traits).toEqual({ support: 'efficient' });
    expect('traits' in units[1]).toBe(false);
  });

  it('前の版の個性「目標」（target）・「交戦」（engage）は、削除したので捨て、ほかの個性は残す（#151）', () => {
    const saved = defaultPlan();
    saved.army.units[0].traits = { target: 'nearest', support: 'near' } as never;
    saved.army.units[1].traits = { engage: 'favorable' } as never;
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const units = loadPlan().army.units;
    expect(units[0].traits).toEqual({ support: 'near' });
    expect('traits' in units[1]).toBe(false);
  });

  it('指示「目標」を保存して読み込める。本陣（既定）・今はない目標・守勢の部隊の目標は持たない（#148）', () => {
    const saved = defaultPlan();
    saved.army.units[0].objective = 'left';
    saved.army.units[1].objective = 'base';
    saved.army.units[2].objective = 'back' as never;
    Object.assign(saved.army.units[3], { operation: 'defense', objective: 'right' });
    saved.enemy.units[0].objective = 'frontRight';
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const plan = loadPlan();
    const units = plan.army.units;
    expect(units[0].objective).toBe('left');
    for (const unit of units.slice(1, 4)) expect('objective' in unit).toBe(false);
    expect(units[3].operation).toBe('defense');
    expect(plan.enemy.units[0].objective).toBe('frontRight');
  });

  it('役割「予備」を保存して読み込める。前に保存した総攻撃の守り（守備）は、守備のまま（#216）', () => {
    const saved = defaultPlan();
    Object.assign(saved.army.units[0], { operation: 'reserve', objective: 'right' });
    for (const unit of saved.enemy.units) if (unit.operation === 'reserve') unit.operation = 'defense';
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(saved) });
    const plan = loadPlan();
    expect(plan.army.units[0].operation).toBe('reserve');
    expect(plan.army.units[0]).not.toHaveProperty('objective');
    expect(plan.strategies?.enemy).toEqual({ id: 'allOut', guards: 3 });
    expect(plan.enemy.units.filter((unit) => unit.operation === 'defense')).toHaveLength(3);
  });
});

describe('青と赤を同じように変える（#106）', () => {
  const stubStorage = (items: Record<string, string>) =>
    vi.stubGlobal('localStorage', { getItem: (key: string) => items[key] ?? null, setItem: () => undefined });
  afterEach(() => vi.unstubAllGlobals());

  it('プリセットは、赤にはそのまま、青には上下を反転して読み込む。プリセット自体は変わらない', () => {
    const cfg = makeConfig();
    const enemy = presetArmy('spread', 'enemy');
    const player = presetArmy('spread', 'player');
    // プリセットは 10 マスの盤面で書いてあるので、15 マスの盤面へ移して置く（#203）
    const fitted = fitArmy(getPreset('spread').army, PRESET_FIELD_SIZE, cfg.fieldSize);
    expect(enemy).toEqual(fitted);
    expect(player).toEqual(mirrorArmy(fitted, cfg.fieldSize));
    expect(validateArmy(enemy, 'enemy', cfg, COMMANDERS)).toEqual([]);
    expect(validateArmy(player, 'player', cfg, COMMANDERS)).toEqual([]);
    player.units[0].pos = { x: 0, y: 0 };
    enemy.units.splice(1);
    expect(getPreset('spread').army.units).toHaveLength(10);
    expect(getPreset('spread').army.units[0].pos).not.toEqual({ x: 0, y: 0 });
  });

  it('盤面を移すときは、横は盤面の幅に合わせて広げ、縦は近いほうの端からの距離を保つ。どのプリセットも 15 マスの盤面の配置範囲に入る（#203）', () => {
    expect(fitPos({ x: 5, y: 2.5 }, 10, 15)).toEqual({ x: 7.5, y: 2.5 });
    expect(fitPos({ x: 0.8, y: 7 }, 10, 15)).toEqual({ x: 1.2, y: 12 });
    expect(fitPos({ x: 10, y: 10 }, 10, 15)).toEqual({ x: 15, y: 15 });
    expect(fitPos({ x: 4, y: 5 }, 10, 15)).toEqual({ x: 6, y: 5 });
    const cfg = makeConfig();
    for (const preset of PRESETS) {
      expect(validateArmy(presetArmy(preset.id, 'enemy'), 'enemy', cfg, COMMANDERS)).toEqual([]);
      expect(validateArmy(presetArmy(preset.id, 'player'), 'player', cfg, COMMANDERS)).toEqual([]);
    }
    expect(validateArmy(defaultPlan().army, 'player', cfg, COMMANDERS)).toEqual([]);
  });

  it('対戦に使う編制は写しなので、対戦しても保存した編制は変わらない', () => {
    const plan = defaultPlan();
    const armies = armiesFor(plan);
    expect(armies).toEqual({ player: plan.army, enemy: plan.enemy });
    armies.player.units[0].pos = { x: 0, y: 0 };
    armies.enemy.units[0].pos = { x: 0, y: 0 };
    expect(plan.army.units[0].pos).not.toEqual({ x: 0, y: 0 });
    expect(plan.enemy.units[0].pos).not.toEqual({ x: 0, y: 0 });
  });

  it('1 対 1 でも対戦できる', () => {
    const plan = defaultPlan();
    plan.army.units.splice(1);
    plan.enemy.units.splice(1);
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
    expect(freeDeployPoint({ units: [] }, 'enemy', cfg)).toEqual({ x: 0.5, y: 14.5 });
    const plan = defaultPlan();
    for (const side of ['player', 'enemy'] as const) {
      const units = side === 'player' ? plan.army.units : plan.enemy.units;
      const point = freeDeployPoint({ units }, side, cfg)!;
      const added = { units: [...units, { ...units[0], id: 'new', pos: point }] };
      expect(validateArmy(added, side, cfg, COMMANDERS)).toEqual([]);
    }
    // 配置範囲（15 × 3 マス）を 45 部隊で埋めると、空きはない
    const full = { units: Array.from({ length: 45 }, (_, i) => ({ ...plan.army.units[0], id: `f${i}`, pos: { x: (i % 15) + 0.5, y: Math.floor(i / 15) + 0.5 } })) };
    expect(freeDeployPoint(full, 'player', cfg)).toBeUndefined();
  });

  it('赤の編制を保存して読み込める。部隊の形は青と同じようにそろえる', () => {
    const plan = defaultPlan();
    plan.enemy.units.splice(2);
    plan.enemy.units[0] = { ...plan.enemy.units[0], path: [{ x: 1, y: 1 }], commanderId: 'waiter', traits: { sight: 'r3', nothing: 'x' } as never };
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(plan) });
    const loaded = loadPlan();
    expect(loaded.enemy.units).toHaveLength(2);
    const enemy = loaded.enemy.units[0];
    expect(enemy.path).toEqual([]);
    expect(enemy.commanderId).toBe(GENERAL_ID);
    expect(enemy.traits).toEqual({ sight: 'r3' });
  });

  it('赤の編制がない前の版の作戦や、形の崩れた赤の編制は、選んでいたプリセットの写しにする', () => {
    const unit = defaultPlan().enemy.units[0];
    const broken = [
      undefined, null, {}, { units: [] }, { units: [{ id: 'e' }] },
      // 知らない兵種・同じ軍の中で ID が重なる（#107 のレビュー）
      { units: [{ ...unit, type: 'foo' }] },
      { units: [unit, { ...unit, pos: { x: 5, y: 9 } }] },
    ];
    for (const enemy of broken) {
      const plan = { ...defaultPlan(), presetId: 'spread', enemy };
      stubStorage({ 'battle-formation:plan:v3': JSON.stringify(plan) });
      expect(loadPlan().enemy).toEqual(presetArmy('spread', 'enemy'));
    }
  });

  it('形の崩れた青の編制は、赤と同じ検査で弾き、初期状態で読み込む', () => {
    const unit = defaultPlan().army.units[0];
    const { pos: _pos, ...noPos } = unit;
    const broken = [{ units: [noPos] }, { units: [{ ...unit, type: 'foo' }] }, { units: [unit, unit] }];
    for (const army of broken) {
      stubStorage({ 'battle-formation:plan:v3': JSON.stringify({ ...defaultPlan(), army }) });
      expect(loadPlan().army).toEqual(defaultPlan().army);
    }
    // 位置が有限の数でない（JSON の 1e400 は Infinity になる）
    const plan = defaultPlan();
    plan.army.units[0].pos.x = 12345;
    const raw = JSON.stringify(plan).replace('12345', '1e400');
    expect(raw).toContain('1e400');
    stubStorage({ 'battle-formation:plan:v3': raw });
    expect(loadPlan().army).toEqual(defaultPlan().army);
  });

  it('知らないプリセットを選んでいたら、最初のプリセットにする', () => {
    const plan = { ...defaultPlan(), presetId: 'nothing', enemy: undefined };
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(plan) });
    const loaded = loadPlan();
    expect(loaded.presetId).toBe(defaultPlan().presetId);
    expect(loaded.enemy).toEqual(presetArmy(defaultPlan().presetId, 'enemy'));
  });
});

describe('軍ごとの作戦の保存（#200）', () => {
  const stubStorage = (items: Record<string, string>) =>
    vi.stubGlobal('localStorage', { getItem: (key: string) => items[key] ?? null, setItem: () => undefined });
  afterEach(() => vi.unstubAllGlobals());

  it('初期状態は、青が総攻撃（守り 0）、赤がプリセットと同じ総攻撃（守り 3）', () => {
    expect(defaultPlan().strategies).toEqual({ player: { id: 'allOut', guards: 0 }, enemy: { id: 'allOut', guards: 3 } });
  });

  it('作戦・守りの数・カスタムの印を保存して読み込める。部隊の役割は読み込むときに入れ直さない', () => {
    const plan = defaultPlan();
    plan.strategies = { player: { id: 'doubleEnvelopment', guards: 2, custom: true }, enemy: { id: 'totalDefense', guards: 4 } };
    plan.army.units[0].objective = 'front';
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(plan) });
    const loaded = loadPlan();
    expect(loaded.strategies).toEqual(plan.strategies);
    expect(loaded.army.units[0].objective).toBe('front');
  });

  it('前の版の保存データ（作戦なし）は、作戦なしのまま読み込み、部隊の役割はそのまま残す', () => {
    const { strategies: _dropped, ...plan } = defaultPlan();
    plan.army.units[0].operation = 'defense';
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(plan) });
    const loaded = loadPlan();
    expect(loaded).not.toHaveProperty('strategies');
    expect(loaded.army.units[0].operation).toBe('defense');
  });

  it('今はない作戦は捨て、守りの数は 0〜5 の整数にそろえ、カスタムの印は true のときだけ残す', () => {
    const plan = { ...defaultPlan(), strategies: { player: { id: 'nothing', guards: 1 }, enemy: { id: 'allOut', guards: 9.6, custom: 'yes' } } };
    expect(normalizePlan(plan as never).strategies).toEqual({ enemy: { id: 'allOut', guards: 5 } });
    const broken = { ...defaultPlan(), strategies: { player: { id: 'flankBreak', guards: 'x' }, enemy: null } };
    expect(normalizePlan(broken as never).strategies).toEqual({ player: { id: 'flankBreak', guards: 3 } });
    expect(normalizePlan({ ...defaultPlan(), strategies: 'broken' } as never)).not.toHaveProperty('strategies');
  });

  it('赤の編制が崩れていてプリセットの写しにしたときは、赤の作戦もプリセットと同じにする', () => {
    const plan = { ...defaultPlan(), presetId: 'dango', enemy: undefined, strategies: { enemy: { id: 'totalDefense', guards: 3 } } };
    stubStorage({ 'battle-formation:plan:v3': JSON.stringify(plan) });
    expect(loadPlan().strategies).toEqual({ enemy: { id: 'allOut', guards: 0 } });
  });
});

describe('盤面の線の表示設定', () => {
  const stubStorage = (items: Record<string, string>) =>
    vi.stubGlobal('localStorage', { getItem: (key: string) => items[key] ?? null, setItem: () => undefined });
  afterEach(() => vi.unstubAllGlobals());
  const KEY = 'battle-formation:field-lines';

  it('保存がなければ、援護で向かう敵（#180）のほかは、すべて表示する', () => {
    stubStorage({});
    expect(loadFieldLines()).toEqual({ reaction: true, movement: true, combat: true, sight: true, ripple: true, support: false });
  });

  it('前の版の設定（sight が反応する距離、insight が読みの範囲）は、反応する距離と索敵範囲に読み替える', () => {
    stubStorage({ [KEY]: JSON.stringify({ sight: false, movement: true, combat: true, insight: true, ripple: false }) });
    expect(loadFieldLines()).toEqual({ reaction: false, movement: true, combat: true, sight: true, ripple: false, support: false });
    stubStorage({ [KEY]: JSON.stringify({ sight: true, insight: false }) });
    expect(loadFieldLines()).toMatchObject({ reaction: true, sight: false });
  });

  it('今の版の設定は、そのまま読む', () => {
    stubStorage({ [KEY]: JSON.stringify({ reaction: true, movement: false, combat: true, sight: false, ripple: true, support: true }) });
    expect(loadFieldLines()).toEqual({ reaction: true, movement: false, combat: true, sight: false, ripple: true, support: true });
  });

  it('援護で向かう敵がない前の版の設定は、ほかの線をそのまま読み、援護で向かう敵は出さない（#180）', () => {
    stubStorage({ [KEY]: JSON.stringify({ reaction: true, movement: false, combat: true, sight: false, ripple: true }) });
    expect(loadFieldLines()).toEqual({ reaction: true, movement: false, combat: true, sight: false, ripple: true, support: false });
  });
});

describe('編成のコピー・貼り付け（#208）', () => {
  it('コピーした文字列を貼り付けると、両軍の部隊・作戦・守備の数・戦闘のルールが同じ編成になり、戦闘の結果も同じになる', () => {
    const plan = defaultPlan();
    plan.army.units[0].traits = { support: 'near' };
    plan.strategies = { player: { id: 'totalDefense', guards: 3 }, enemy: { id: 'flankBreak', guards: 2 } };
    plan.damageMode = 'single';
    plan.battleRippleRadius = 4.5;
    const text = serializePlan(plan);
    const parsed = parsePlan(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.plan).toEqual(JSON.parse(text));
    const before = runBattle(armiesFor(plan), configFor(plan), COMMANDERS);
    const after = runBattle(armiesFor(parsed.plan), configFor(parsed.plan), COMMANDERS);
    expect([after.winner, after.reason, after.time]).toEqual([before.winner, before.reason, before.time]);
  });

  it('読めない文字列は、理由を返して読まない', () => {
    const plan = defaultPlan();
    const cases: [string, RegExp][] = [
      ['', /空/],
      ['  ', /空/],
      ['{ army:', /JSON/],
      ['42', /形/],
      ['null', /形/],
      [JSON.stringify({ ...plan, army: { units: [] } }), /味方の部隊/],
      [JSON.stringify({ ...plan, enemy: undefined }), /敵の部隊/],
      [JSON.stringify({ ...plan, enemy: { units: [{ id: 'x', type: 'dragon', pos: { x: 1, y: 14 }, path: [] }] } }), /敵の部隊/],
      [JSON.stringify({ ...plan, damageMode: undefined }), /ダメージ方式/],
      [JSON.stringify({ ...plan, damageMode: 'bogus' }), /ダメージ方式/],
    ];
    for (const [text, error] of cases) {
      const parsed = parsePlan(text);
      expect(parsed.ok, text).toBe(false);
      if (!parsed.ok) expect(parsed.error, text).toMatch(error);
    }
  });

  it('保存データの読み込みでは、前と同じく、赤の編制がなければプリセットの写しにする。ダメージ方式が読めなければ既定（接敵中の敵に分ける）にする', () => {
    const plan = defaultPlan();
    const parsed = parsePlan(JSON.stringify({ ...plan, enemy: undefined, damageMode: 'bogus' }), { strict: false });
    expect(parsed.ok && parsed.plan.enemy).toEqual(presetArmy(plan.presetId, 'enemy'));
    expect(parsed.ok && parsed.plan.damageMode).toBe('split');
    expect(parsed.ok && configFor(parsed.plan).damageMode).toBe('split');
  });

  it('ダメージ方式は、保存・コピーしたときのまま読む（既定が変わる前の「接敵中の全員へ」も変えない。#211）', () => {
    expect(defaultPlan().damageMode).toBe('split');
    for (const damageMode of ['split', 'all', 'single'] as const) {
      for (const strict of [true, false]) {
        const parsed = parsePlan(JSON.stringify({ ...defaultPlan(), damageMode }), { strict });
        expect(parsed.ok && configFor(parsed.plan).damageMode).toBe(damageMode);
      }
    }
  });
});
