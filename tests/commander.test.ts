import { describe, expect, it } from 'vitest';
import {
  battlefieldViewFor,
  combatRulesOf,
  dist,
  OBJECTIVE_IDS,
  objectivePoint,
  resolveTraits,
  runBattle,
  Simulation,
  TRAIT_IDS,
  traitLevels,
  validateArmy,
  type BattleSetup,
  type Commander,
  type Objective,
  type Operation,
  type Side,
  type TraitLevel,
  type TraitSetup,
  type OrderIntent,
  type UnitView,
} from '../src/core';
import { AIM_PRIORITY, aimLabel, AIMS, chooseAim, PROTECT_RANGE, type AimCandidate, type AimId } from '../src/data/aims';
import { COMMANDERS, GENERAL_ID, traitInEffect } from '../src/data/commanders';
import { getPreset, mirrorArmy } from '../src/data/presets';
import { applyStrategy } from '../src/data/strategies';
import { defaultPlan, presetArmy } from '../src/ui/state';
import { makeConfig as makeFieldConfig } from '../src/core';
import { makeConfig, soloArmy, TEST_FIELD_SIZE } from './helpers';

const unitOf = (sim: Simulation, id: string) => sim.frames.at(-1)!.units.find((u) => u.id === id);
/** 全部隊に付ける武将 */
const general = COMMANDERS[GENERAL_ID];
const G = GENERAL_ID;
/** 索敵の段階「超遠距離」を、戦場の全体が見える広さにした設定（開戦から遠くの敵が見えている場面で、索敵範囲と関係のない動きを確かめるため） */
const wideSight = (overrides: Parameters<typeof makeConfig>[0] = {}) =>
  makeConfig({ ...overrides, sightRange: { ...makeConfig().sightRange, r5: 20 } });
/** 作戦「守勢」（前の版の、持ち場が「本陣の前」） */
const DEFENSE = 'defense' as const;

describe('武将', () => {
  it('個性のない部隊は、敵がいても、敵の本陣へまっすぐ向かい、反応は「通り抜ける」（振る舞いは core.test の「反応「通り抜ける」」で確かめる）', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: G }]),
      enemy: soloArmy([
        { id: 'far', type: 'spear', pos: { x: 8, y: 8 }, reaction: 'hold' },
        { id: 'near', type: 'spear', pos: { x: 1, y: 9 }, reaction: 'hold' },
      ]),
    };
    const cfg = makeConfig();
    const sim = new Simulation(setup, cfg, COMMANDERS);
    for (let i = 0; i < 2 / cfg.dt; i++) sim.step();
    // 2 秒で、向きを変える間を除いて、敵の本陣へ近づいている
    const goal = { x: 5, y: 10 };
    expect(dist(unitOf(sim, 'P:a')!, goal)).toBeLessThan(dist({ x: 2, y: 2 }, goal) - cfg.speed);
    expect(sim.events.filter((ev) => ev.kind === 'order')).toEqual([
      { time: 0, kind: 'order', unit: 'P:a', aim: 'raid', intent: { kind: 'goal' }, reaction: 'pass' },
    ]);
  });

  it('個性のない部隊は、敵がいなくても敵の本陣へ向かう', () => {
    const self: UnitView = {
      id: 'P:a', side: 'player', type: 'spear', pos: { x: 2, y: 2 }, heading: 0, strength: 1000, engaged: false, contacted: false,
    };
    const view = battlefieldViewFor(self, [self], {
      time: 0, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits(undefined), sightRange: 20, goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } },
    });
    expect(general.decide(view)).toEqual({ aim: 'raid', intent: { kind: 'goal' }, path: [{ x: 5, y: 10 }], reaction: 'pass' });
  });

  it('同じ指示を出し直しても、経路をどこまで進んだかを保つ', () => {
    const route: Commander = {
      id: 'route', name: '経路', description: '決まった 2 点を順にたどる',
      decide: () => ({ intent: { kind: 'move', point: { x: 2, y: 6 } }, path: [{ x: 2, y: 4 }, { x: 2, y: 6 }], reaction: 'hold' }),
    };
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: 'route' }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 9, y: 9.5 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ timeLimit: 8 });
    const r = runBattle(setup, cfg, { route });
    const ys = r.frames.map((f) => f.units.find((u) => u.id === 'P:a')!.y);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThanOrEqual(ys[i - 1] - 1e-9);
    expect(ys.at(-1)).toBeCloseTo(6, 6);
    expect(r.events.filter((ev) => ev.kind === 'order')).toHaveLength(1);
  });

  it('経路が同じなら、反応だけを変えても経路をどこまで進んだかを保つ', () => {
    // 2 点目に近づいたら反応を変える武将
    const route: Commander = {
      id: 'route', name: '経路', description: '決まった 2 点を順にたどり、2 点目の近くで反応を変える',
      decide: (view) => ({
        intent: { kind: 'move', point: { x: 2, y: 6 } },
        path: [{ x: 2, y: 4 }, { x: 2, y: 6 }],
        reaction: view.self.pos.y > 5 ? 'advance' : 'hold',
      }),
    };
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: 'route' }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 9, y: 9.5 }, reaction: 'hold' }]),
    };
    const r = runBattle(setup, makeConfig({ timeLimit: 8 }), { route });
    const ys = r.frames.map((f) => f.units.find((u) => u.id === 'P:a')!.y);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThanOrEqual(ys[i - 1] - 1e-9);
    expect(ys.at(-1)).toBeCloseTo(6, 6);
    expect(r.events.filter((ev) => ev.kind === 'order').map((ev) => ev.kind === 'order' && ev.reaction)).toEqual(['hold', 'advance']);
  });

  it('武将の付いた部隊の到着は進軍の合図にできない', () => {
    const army = soloArmy([
      { id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: G, path: [{ x: 2, y: 3, id: 'p1' }] },
      { id: 'b', type: 'spear', pos: { x: 8, y: 2 }, path: [{ x: 8, y: 3 }], marchStart: { kind: 'arrival', allyId: 'a', waypointId: 'p1' } },
    ]);
    expect(validateArmy(army, 'player', makeConfig(), COMMANDERS)).toEqual(['武将の付いた部隊の到着は進軍の合図にできない: b']);
  });

  describe('押し通す部隊の個性「索敵」', () => {
    // (5, 2) から敵の本陣 (5, 10) へまっすぐ進む、押し通す部隊
    const self: UnitView = {
      id: 'P:a', side: 'player', type: 'spear', pos: { x: 5, y: 2 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
    };
    const ranges = makeConfig().sightRange;
    const enemyAt = (id: string, x: number, y: number): UnitView => ({ ...self, id, side: 'enemy', pos: { x, y } });
    // sight は索敵の段階か、索敵範囲の広さ（マス。段階と関係のない道の選び方を確かめるときに使う）
    const decide = (sight: keyof typeof ranges | number, enemies: UnitView[], me: UnitView = self, current?: { intent: OrderIntent; aim: string }) =>
      general.decide(battlefieldViewFor(me, [me, ...enemies], {
        time: 5, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits(typeof sight === 'number' ? {} : { sight }),
        sightRange: typeof sight === 'number' ? sight : ranges[sight],
        goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, currentIntent: current?.intent, currentAim: current?.aim,
      }));
    const direct = { aim: 'raid', intent: { kind: 'goal' }, path: [{ x: 5, y: 10 }], reaction: 'pass' };
    const via = (x: number, y: number) => ({ aim: 'raid', intent: { kind: 'move', point: { x, y } }, path: [{ x, y }, { x: 5, y: 10 }], reaction: 'pass' });
    // 道の右寄りに、4.66 マス先の敵
    const blocker = enemyAt('E:b', 6.2, 6.5);
    /** 段階の違いを確かめるときの自分の位置。blocker まで 3.89 マス（範囲 3.5 の「2」には見えず、範囲 4 の「3」には見える） */
    const closer: UnitView = { ...self, pos: { x: 5, y: 2.8 } };

    it('索敵範囲の中に道をふさぐ敵がいれば、横にずらした経由点から本陣へ向かう。範囲の外なら、まっすぐ向かう', () => {
      expect(decide('r2', [blocker], closer)).toEqual(direct);
      expect(decide('r3', [blocker], closer)).toEqual(via(4.5, 6.5));
      expect(decide('r5', [blocker], closer)).toEqual(via(4.5, 6.5));
    });

    it('まっすぐの道より大きく遠回りしないと避けられない敵なら、まっすぐ押し通す', () => {
      expect(decide(8.5, [enemyAt('E:b', 5, 6)])).toEqual(direct);
    });

    it('選んだ経由点は、ふさがれない限り、通り過ぎるまで変えない。通り過ぎたら、経由点へ戻らない', () => {
      // 今選び直すなら (4.5, 6.5) が一番短いが、前に選んだ (3.5, 6.5) がふさがれていないので、そのまま進む
      const before = { intent: via(3.5, 6.5).intent as OrderIntent, aim: 'raid' };
      expect(decide(8.5, [blocker])).toEqual(via(4.5, 6.5));
      expect(decide(8.5, [blocker], self, before)).toEqual(via(3.5, 6.5));
      // 経由点 (4.5, 6.5) の高さを過ぎた位置で、まっすぐの道はまだ左前の敵にふさがれている。
      // 経由点を通る道はふさがれていないが、通り過ぎたので戻らない（ここでは、ほかに空いた道がないので、まっすぐ押し通す）
      const passed: UnitView = { ...self, pos: { x: 3, y: 7 } };
      const current = { intent: via(4.5, 6.5).intent as OrderIntent, aim: 'raid' };
      expect(decide(8.5, [enemyAt('E:l', 2.6, 8.6)], passed, current)).toEqual(direct);
    });

    it('まっすぐの道が空いたら、選んでいた経由点があっても、まっすぐ向かう', () => {
      const current = { intent: via(4.5, 6.5).intent as OrderIntent, aim: 'raid' };
      expect(decide(8.5, [], self, current)).toEqual(direct);
    });

    it('敵の本陣の周りの敵（どこから入っても避けられない敵）は、道をふさぐ敵に数えない', () => {
      for (const guard of [enemyAt('E:g', 5, 9), enemyAt('E:g', 4, 9.5)]) {
        expect(decide(8.5, [guard])).toEqual(direct);
        expect(decide(8.5, [blocker, guard])).toEqual(via(4.5, 6.5));
      }
    });

    it('一番手前のふさぐ敵の高さで回り道が見つからなければ、その先のふさぐ敵の高さで探す', () => {
      // すぐ横（道から 1.4 マス）の敵の高さでは、横へずれると大きく遠回りになる
      expect(decide(5.5, [blocker, enemyAt('E:s', 6.4, 2.04)])).toEqual(via(4.5, 6.5));
    });
  });

  it('守勢の部隊は、自分から外れた敵には動かず、自分に近づいた敵だけを迎え撃つ（迎撃：標準）', () => {
    const run = (path: { x: number; y: number }[]) => runBattle({
      // 止まる敵が見えるように、索敵を超遠距離（5 マス）にする
      player: soloArmy([{ id: 'g', type: 'spear', pos: { x: 5, y: 1.5 }, commanderId: G, operation: DEFENSE, traits: { sight: 'r5' } }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 8, y: 8 }, path, reaction: 'hold' }]),
    }, makeConfig({ timeLimit: 30 }), COMMANDERS);

    // 自分から 3 マスより遠く（4.72 マス）で止まる敵：見えているが、その場を動かない
    const passing = run([{ x: 9, y: 4 }]);
    expect(passing.reason).toBe('timeout');
    for (const frame of passing.frames) expect(frame.units.find((u) => u.id === 'P:g')).toMatchObject({ x: 5, y: 1.5 });

    // 本陣へ向かう敵：自分から 3 マス以内に入ってから迎え撃つ
    const raid = run([{ x: 5, y: 0 }]);
    expect(raid).toMatchObject({ winner: 'player', reason: 'annihilation' });
    const attack = raid.events.find((ev) => ev.kind === 'order' && ev.intent.kind === 'attack')!;
    const enemyAt = raid.frames.find((f) => Math.abs(f.time - attack.time) < 1e-9)!.units.find((u) => u.id === 'E:e')!;
    expect(dist(enemyAt, { x: 5, y: 1.5 })).toBeLessThanOrEqual(3);
    const before = raid.frames.filter((f) => f.time < attack.time - 1e-9);
    for (const frame of before) expect(frame.units.find((u) => u.id === 'P:g')).toMatchObject({ x: 5, y: 1.5 });
  });

  it('守勢の部隊は、置いた位置（持ち場）にとどまり、敵が見えていなければ前を向いて待つ（#206）', () => {
    for (const pos of [{ x: 8, y: 3 }, { x: 6.7, y: 2.7 }, { x: 9, y: 1 }, { x: 2.1, y: 2.4 }]) {
      const r = runBattle({
        player: soloArmy([{ id: 'g', type: 'spear', pos, commanderId: G, operation: DEFENSE }]),
        enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 1, y: 9 }, reaction: 'hold' }]),
      }, makeConfig({ timeLimit: 10 }), COMMANDERS);
      for (const frame of r.frames) expect(frame.units.find((u) => u.id === 'P:g')).toMatchObject({ ...pos, heading: Math.PI / 2 });
      expect(r.events.filter((ev) => ev.kind === 'order').map((ev) => ev.kind === 'order' && ev.intent)).toEqual([{ kind: 'hold', front: true }]);
    }
  });

  it('並んで持ち場へ下がる守勢の部隊どうしがふさぎ合っても、前へ流されずに持ち場へ戻る（#206）', () => {
    // 前を向いて下がる部隊は、向きでは回り込む側を選ばない（向きで選ぶと前寄りへ回り続け、30 秒以上流された）
    const config = makeFieldConfig();
    const player = presetArmy('standard', 'player');
    const enemy = presetArmy('standard', 'enemy');
    applyStrategy(player, 'player', { id: 'totalDefense', guards: 3 }, config.fieldSize);
    applyStrategy(enemy, 'enemy', { id: 'flankBreak', guards: 3 }, config.fieldSize);
    const result = runBattle({ player, enemy }, config, COMMANDERS);
    const orders = result.events.filter((ev) => ev.kind === 'order');
    const end = result.frames.at(-1)!.time;
    const backsteps = orders.filter((ev) => ev.aim === 'post' && ev.intent.kind === 'backstep');
    expect(backsteps.length).toBeGreaterThan(0);
    for (const order of backsteps) {
      const next = orders.find((ev) => ev.unit === order.unit && ev.time > order.time);
      const destroyed = result.events.find((ev) => ev.kind === 'destroyed' && ev.unit === order.unit);
      const until = Math.min(next?.time ?? end, destroyed?.time ?? end);
      expect(until - order.time, `${order.unit} ${order.time}`).toBeLessThan(8);
    }
  });

  it('迎え撃ちに出た守勢の部隊は、敵を倒したあと、前を向いたまま下がって持ち場へ戻る（#206）', () => {
    // 有利な騎馬隊が、本陣へ向かう弓隊を迎え撃って倒し、持ち場 (5, 2) へ戻る
    const r = runBattle({
      player: soloArmy([{ id: 'g', type: 'cavalry', pos: { x: 5, y: 2 }, commanderId: G, operation: DEFENSE, traits: { protect: 'early' } }]),
      // 戦いを続けるため、見えない奥（1, 9.5）にもう 1 部隊とどまらせる
      enemy: soloArmy([
        { id: 'e', type: 'archer', pos: { x: 5, y: 9 }, path: [{ x: 5, y: 0 }], reaction: 'hold' },
        { id: 'f', type: 'spear', pos: { x: 1, y: 9.5 }, reaction: 'hold' },
      ]),
    }, makeConfig({ timeLimit: 40, damageMode: 'all' }), COMMANDERS);
    const orders = r.events.flatMap((ev) => (ev.kind === 'order' && ev.unit === 'P:g' ? [ev] : []));
    expect(r.events.some((ev) => ev.kind === 'destroyed' && ev.unit === 'E:e')).toBe(true);
    // 迎え撃ち（defend）のあとの、最初の持ち場の指示
    const defend = orders.find((ev) => ev.aim === 'defend')!;
    const back = orders.find((ev) => ev.time > defend.time && ev.aim === 'post')!;
    expect(back.intent).toEqual({ kind: 'backstep', point: { x: 5, y: 2 }, front: true });
    // 下がるあいだも前（上）を向いたまま。最後は持ち場に着いて待つ
    const returning = r.frames.filter((f) => f.time > back.time + 1.5 && f.units.find((u) => u.id === 'P:g')!.y > 2.2);
    expect(returning.length).toBeGreaterThan(0);
    for (const frame of returning) expect(frame.units.find((u) => u.id === 'P:g')!.heading).toBeCloseTo(Math.PI / 2);
    // 持ち場に着いたとみなす 0.1 マスの中で止まる
    expect(dist(r.frames.at(-1)!.units.find((u) => u.id === 'P:g')!, { x: 5, y: 2 })).toBeLessThanOrEqual(0.1);
    expect(orders.at(-1)!.intent).toEqual({ kind: 'hold', front: true });
  });

  it('武将の付いた部隊は開戦前の経路の行動履歴を残さない', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: G, path: [{ x: 2, y: 3 }] },
        { id: 'b', type: 'spear', pos: { x: 8, y: 2 }, path: [{ x: 8, y: 3 }] },
      ]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 9 }, reaction: 'hold' }]),
    };
    const r = runBattle(setup, makeConfig(), COMMANDERS);
    expect(r.marchEvents.some((ev) => ev.unit === 'P:a')).toBe(false);
    expect(r.marchEvents.some((ev) => ev.unit === 'P:b' && ev.kind === 'arrive')).toBe(true);
  });

  it('存在しない武将を指定すると設定の誤りになる', () => {
    const army = soloArmy([{ id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: 'nobody' }]);
    expect(validateArmy(army, 'player', makeConfig(), COMMANDERS)).toEqual(['存在しない武将: a (nobody)']);
    // 武将の一覧を省くと、実行と同じく武将はいないものとして扱う
    expect(validateArmy(soloArmy([{ id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: G }]), 'player', makeConfig()))
      .toEqual([`存在しない武将: a (${G})`]);
    const setup: BattleSetup = { player: army, enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 9 } }]) };
    expect(() => runBattle(setup, makeConfig(), COMMANDERS)).toThrow('存在しない武将');
  });

  it('存在しない個性や段階は、開戦前の検証でエラーになる', () => {
    const army = soloArmy([
      { id: 'a', type: 'spear', pos: { x: 2, y: 1 }, traits: { bravery: 'high' } as never },
      { id: 'b', type: 'spear', pos: { x: 4, y: 1 }, traits: { sight: 'extreme' } as never },
      { id: 'c', type: 'spear', pos: { x: 6, y: 1 }, traits: { sight: 'r5' } },
      // 削除した個性（#142）も、存在しない個性になる
      { id: 'd', type: 'spear', pos: { x: 8, y: 1 }, traits: { caution: 'high' } as never },
    ]);
    expect(validateArmy(army, 'player', makeConfig(), COMMANDERS)).toEqual([
      '存在しない個性: a (bravery)',
      '存在しない個性の段階: b (sight: extreme)',
      '存在しない個性: d (caution)',
    ]);
  });

  it('存在しない作戦は、開戦前の検証でエラーになる（指定がなければ攻勢）', () => {
    const army = soloArmy([
      { id: 'a', type: 'spear', pos: { x: 2, y: 1 }, operation: 'retreat' as never },
      { id: 'b', type: 'spear', pos: { x: 4, y: 1 }, operation: 'defense' },
      { id: 'c', type: 'spear', pos: { x: 6, y: 1 } },
    ]);
    expect(validateArmy(army, 'player', makeConfig(), COMMANDERS)).toEqual(['存在しない作戦: a (retreat)']);
  });

  it('武将は、自分の部隊の作戦を受け取り、味方の作戦も見える（敵の作戦は見えない）', () => {
    const seen = new Map<string, { operation: Operation; allies: (Operation | undefined)[]; enemies: (Operation | undefined)[] }>();
    const recorder: Commander = {
      id: 'recorder', name: '記録', description: '',
      decide(view) {
        seen.set(view.self.id, { operation: view.operation, allies: view.allies.map((a) => a.operation), enemies: view.enemies.map((e) => e.operation) });
        return undefined;
      },
    };
    const sim = new Simulation({
      player: soloArmy([
        { id: 'd', type: 'spear', pos: { x: 4, y: 1 }, commanderId: 'recorder', operation: 'defense', traits: { sight: 'r5' } },
        { id: 'o', type: 'spear', pos: { x: 6, y: 1 }, commanderId: 'recorder' },
      ]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 8 }, operation: 'defense' }]),
    }, wideSight(), { recorder });
    sim.step();
    expect(seen.get('P:d')).toEqual({ operation: 'defense', allies: ['offense'], enemies: [undefined] });
    expect(seen.get('P:o')).toEqual({ operation: 'offense', allies: ['defense'], enemies: [] });
  });

  it('個性は自前の指定だけを読み、武将が書き換えても部隊の個性は変わらない', () => {
    // 継承したプロパティは、検証（traitErrors）と同じく読まない
    expect(resolveTraits(Object.create({ sight: 'r5' }))).toEqual({ sight: 'r2', support: 'danger', protect: 'normal', orders: 'faithful', onSight: 'proceed' });
    const traits = resolveTraits({ sight: 'r1' });
    expect(Object.isFrozen(traits)).toBe(true);
    expect(() => { (traits as { sight: string }).sight = 'r5'; }).toThrow(TypeError);
  });

  it('武将は、自分の部隊の個性を受け取る（指定のない個性は既定の段階）', () => {
    const seen = new Map<string, unknown>();
    const spy: Commander = {
      id: 'spy', name: '記録', description: '',
      decide(view) {
        seen.set(view.self.id, view.traits);
        return undefined;
      },
    };
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'careful', type: 'spear', pos: { x: 3, y: 1 }, commanderId: 'spy', traits: { sight: 'r5' } },
        { id: 'plain', type: 'spear', pos: { x: 6, y: 1 }, commanderId: 'spy' },
      ]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 9 }, commanderId: 'spy', traits: { protect: 'early' } }]),
    };
    runBattle(setup, makeConfig({ timeLimit: 0.1 }), { spy });
    expect(seen.get('P:careful')).toEqual({ sight: 'r5', support: 'danger', protect: 'normal', orders: 'faithful', onSight: 'proceed' });
    expect(seen.get('P:plain')).toEqual({ sight: 'r2', support: 'danger', protect: 'normal', orders: 'faithful', onSight: 'proceed' });
    expect(seen.get('E:e')).toEqual({ sight: 'r2', support: 'danger', protect: 'early', orders: 'faithful', onSight: 'proceed' });
  });

  it('どちらの軍の武将にも、自軍の本陣が下に見え、返した経路は軍に合わせて戻される', () => {
    const seen: Record<string, { pos: { x: number; y: number }; ownGoal: { x: number; y: number }; enemyGoal: { x: number; y: number }; enemy: { x: number; y: number } }> = {};
    // 自軍の本陣から見て (2, 3) の地点へ向かう武将
    const recorder: Commander = {
      id: 'recorder',
      name: '記録',
      description: '',
      decide(view) {
        seen[view.self.id] ??= { pos: view.self.pos, ownGoal: view.ownGoal, enemyGoal: view.enemyGoal, enemy: view.enemies[0].pos };
        return { intent: { kind: 'move', point: { x: 2, y: 3 } }, path: [{ x: 2, y: 3 }], reaction: 'hold' };
      },
    };
    const sim = new Simulation({
      // 相手が見えるように、索敵範囲を一番広くする（wideSight）
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 4, y: 1 }, commanderId: 'recorder', traits: { sight: 'r5' } }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 6, y: 8 }, commanderId: 'recorder', traits: { sight: 'r5' } }]),
    }, wideSight(), { recorder });
    while (sim.time < 20) sim.step();

    expect(seen['P:a']).toEqual({ pos: { x: 4, y: 1 }, ownGoal: { x: 5, y: 0 }, enemyGoal: { x: 5, y: 10 }, enemy: { x: 6, y: 8 } });
    // 敵側の武将には、盤面を上下反転して見せる
    expect(seen['E:b']).toEqual({ pos: { x: 6, y: 2 }, ownGoal: { x: 5, y: 0 }, enemyGoal: { x: 5, y: 10 }, enemy: { x: 4, y: 9 } });
    // 返した経路は、敵側では盤面の (2, 7) になる
    expect(unitOf(sim, 'P:a')).toMatchObject({ x: 2, y: 3 });
    expect(unitOf(sim, 'E:b')).toMatchObject({ x: 2, y: 7 });
    const orders = sim.events.filter((ev) => ev.kind === 'order');
    expect(orders.map((ev) => ev.kind === 'order' && ev.intent)).toEqual([
      { kind: 'move', point: { x: 2, y: 3 } },
      { kind: 'move', point: { x: 2, y: 7 } },
    ]);
  });

  it('決定性：武将の付いた 10 対 10 を 2 回実行すると完全一致する', () => {
    const player = mirrorArmy(getPreset('standard').army);
    player.units.forEach((unit, i) => {
      unit.commanderId = G;
      unit.traits = i < 7 ? {} : { support: 'efficient' };
    });
    const setup: BattleSetup = { player, enemy: getPreset('dango').army };
    for (const mode of ['split', 'all', 'single'] as const) {
      const a = runBattle(setup, makeConfig({ damageMode: mode }), COMMANDERS);
      const b = runBattle(structuredClone(setup), makeConfig({ damageMode: mode }), COMMANDERS);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(a.events.some((ev) => ev.kind === 'order')).toBe(true);
    }
  });
});

describe('索敵の段階', () => {
  const ranges = makeConfig().sightRange;

  it('段階が上がるほど、索敵範囲が広い。どの段階でも、反応する距離より広い', () => {
    const levels = traitLevels('sight');
    expect(ranges[levels[0]]).toBeGreaterThan(makeConfig().reactionRadius);
    for (let i = 1; i < levels.length; i++) expect(ranges[levels[i]]).toBeGreaterThan(ranges[levels[i - 1]]);
  });
});

describe('個性が効くかどうか（traitInEffect）', () => {
  // 全部隊に同じ個性の組み合わせ（base）を付け、1 つの個性の段階だけを変えて、2 つの盤面で戦わせる。
  // - 初期配置 対 団子型
  // - 標準型を上下反転した配置 対 分散型（「迎撃」（前の版の「守り」）は、初期配置ではどの敵とも動きが変わらなかったため。#93）
  // 効く個性は、どちらかの盤面で動きが変わり、効かない個性は、どちらの盤面でも変わらないことを確かめる（時間がかかるので盤面は増やさない）
  const boards = [
    { player: () => defaultPlan(TEST_FIELD_SIZE).army, enemy: 'dango' },
    { player: () => mirrorArmy(getPreset('standard').army), enemy: 'spread' },
  ] as const;
  // 守勢の部隊は、迎撃を「慎重」にする。迎撃を自分から測るので（#135）、既定の「標準」では、見えた敵（索敵 近距離 3.5 マス）の
  // ほとんどに先に迎え撃ちに出て、援護などのほかの狙いを選ぶ場面が、この盤面ではなくなるため
  const bases: [string, TraitSetup, Operation][] = [['個性なし', {}, 'offense'], ['守勢', { protect: 'near' }, DEFENSE]];
  const changes = (base: TraitSetup, operation: Operation, traitId: (typeof TRAIT_IDS)[number], board: (typeof boards)[number]) =>
    new Set(traitLevels(traitId).map((level) => {
      const units = board.player().units.map((unit) => ({ ...unit, commanderId: G, operation, traits: { ...base, [traitId]: level } }));
      // 動き（全フレームの位置・向き・残兵）で比べる。出来事で比べると、狙いの名前が変わるだけでも違いになるため（#96 のレビュー）
      return JSON.stringify(runBattle({ player: { units }, enemy: getPreset(board.enemy).army }, makeConfig(), COMMANDERS).frames);
    })).size > 1;

  it.each(bases.flatMap(([name, base, operation]) => TRAIT_IDS.map((traitId) => [name, traitId, base, operation] as const)))(
    '%s の部隊に %s を付けたとき、効くかどうかのとおりに動きが変わる',
    (_, traitId, base, operation) => {
      const inEffect = traitInEffect(resolveTraits(base), operation, traitId);
      expect(boards.some((board) => changes(base, operation, traitId, board))).toBe(inEffect);
    },
  );
});

describe('武将の狙い', () => {
  const orderFor = (aim: AimId, score: number): AimCandidate => ({ aim, score, order: { intent: { kind: 'hold' }, path: [], reaction: 'hold' } });

  it('点数の一番高い狙いを選び、指示に狙いを付ける', () => {
    expect(chooseAim([orderFor('support', 40), orderFor('raid', 60)], ['support', 'raid'])?.aim).toBe('raid');
    expect(chooseAim([orderFor('raid', 60), orderFor('support', 40)], ['support', 'raid'])).toEqual({
      aim: 'raid', intent: { kind: 'hold' }, path: [], reaction: 'hold',
    });
  });

  it('同じ点数なら、候補の並びではなく、優先順で前にある狙いを選ぶ', () => {
    const tied = [orderFor('raid', 50), orderFor('support', 50)];
    expect(chooseAim(tied, ['support', 'raid'])?.aim).toBe('support');
    expect(chooseAim(tied, ['raid', 'support'])?.aim).toBe('raid');
  });

  it('今は選べない狙い（undefined）、優先順にない狙い、点数が数でない狙いは選ばない。選べる狙いがなければ指示を返さない', () => {
    expect(chooseAim([undefined, orderFor('raid', 10)], ['support', 'raid'])?.aim).toBe('raid');
    expect(chooseAim([orderFor('defend', 100), orderFor('raid', 10)], ['support', 'raid'])?.aim).toBe('raid');
    expect(chooseAim([orderFor('support', NaN), orderFor('raid', 10)], ['support', 'raid'])?.aim).toBe('raid');
    expect(chooseAim([undefined], ['support'])).toBeUndefined();
    expect(chooseAim([], ['support'])).toBeUndefined();
  });

  it('武将は狙いの候補を宣言し、対戦で出す指示の狙いは宣言した候補のどれか', () => {
    expect(general.aims?.length).toBeGreaterThan(0);
    for (const aim of general.aims ?? []) expect(Object.keys(AIMS)).toContain(aim);
    const used = new Map<string, Set<string>>();
    for (const [name, traits, operation] of [['個性なし', {}, 'offense'], ['守勢', {}, DEFENSE]] as const) {
      const units = defaultPlan(TEST_FIELD_SIZE).army.units.map((unit) => ({ ...unit, traits, operation }));
      const r = runBattle({ player: { units }, enemy: getPreset('standard').army }, makeConfig(), COMMANDERS);
      const aims = r.events.flatMap((ev) => (ev.kind === 'order' && ev.unit.startsWith('P:') ? [ev.aim] : []));
      expect(aims.length).toBeGreaterThan(0);
      used.set(name, new Set(aims.map(String)));
      for (const aim of aims) expect(general.aims).toContain(aim);
    }
    // 援護は「なし」がなくなったので、個性なしの部隊も助けに行く（#174）
    expect(used.get('個性なし')).toEqual(new Set(['raid', 'support']));
    expect(used.get('守勢')).toEqual(new Set(['post', 'defend', 'support']));
  });

  it('指示の狙いだけが変わったときも、行動履歴の出来事を残す', () => {
    // 同じ指示のまま、2 秒目から狙いだけを変える武将
    const switcher: Commander = {
      id: 'switcher',
      name: '切り替え',
      description: '',
      decide: (view) => ({ aim: view.time < 2 ? 'wait' : 'defend', intent: { kind: 'hold' }, path: [], reaction: 'hold' }),
    };
    const sim = new Simulation({
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: 'switcher' }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 8, y: 8 }, reaction: 'hold' }]),
    }, makeConfig(), { switcher });
    while (sim.time < 4) sim.step();
    const orders = sim.events.filter((ev) => ev.kind === 'order');
    expect(orders.map((ev) => ev.kind === 'order' && ev.aim)).toEqual(['wait', 'defend']);
  });

  it('狙いの名前：狙いの id から引き、狙いのない指示や知らない id では名前を返さない', () => {
    expect(aimLabel('raid')).toBe('敵の本陣を目指す');
    expect(aimLabel(undefined)).toBeUndefined();
    expect(aimLabel('nobody')).toBeUndefined();
    expect(aimLabel('toString')).toBeUndefined();
  });

  it('狙いを付けない武将の指示では、出来事に狙いの項目を入れない', () => {
    const plain: Commander = {
      id: 'plain', name: '素', description: '', decide: () => ({ intent: { kind: 'hold' }, path: [], reaction: 'hold' }),
    };
    const sim = new Simulation({
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: 'plain' }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 8, y: 8 }, reaction: 'hold' }]),
    }, makeConfig(), { plain });
    sim.step();
    expect(sim.events.filter((ev) => ev.kind === 'order').map((ev) => 'aim' in ev)).toEqual([false]);
  });
});

describe('個性「援護」（#138・#174）：味方の戦いを倒れるまでの時間で見積もり、どの戦いを先に助けるかを段階で選ぶ', () => {
  // 自軍の本陣の近くにいる、交戦していない騎馬隊（前＝y が増える向きを向いている）
  const self: UnitView = {
    id: 'P:s', side: 'player', type: 'cavalry', pos: { x: 5, y: 1 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: true,
  };
  const ally = (id: string, x: number, y: number, strength = 1000, type: UnitView['type'] = 'spear', extra: Partial<UnitView> = {}): UnitView =>
    ({ ...self, id, pos: { x, y }, strength, type, engaged: true, ...extra });
  // 敵は、下にいる味方の方（y が減る向き）を向いて戦っている
  const enemy = (id: string, x: number, y: number, strength = 1000, type: UnitView['type'] = 'archer'): UnitView =>
    ({ ...self, id, side: 'enemy', pos: { x, y }, heading: -Math.PI / 2, strength, type, engaged: true });
  type Level = TraitLevel<'support'>;
  const decide = (level: Level, units: UnitView[], me: UnitView = self, base: TraitSetup = {}, operation?: Operation) => general.decide(battlefieldViewFor(me, [me, ...units], {
    time: 40, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...base, support: level }), operation, sightRange: 20,
    goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, combat: combatRulesOf(makeConfig()),
  }));
  const choice = (...args: Parameters<typeof decide>) => {
    const order = decide(...args);
    return order?.aim === 'support' && order.intent.kind === 'attack' ? order.intent.target : order?.aim;
  };
  const LEVELS = ['near', 'danger', 'efficient'] as const;
  // 味方の槍（残兵 1000）が、自分から 3 マス先で、槍に強い弓（残兵 1000）と戦っている。
  // 味方は毎秒 150 受けて 6.7 秒で倒れ、弓は毎秒 67 しか受けないので倒しきるまで 15 秒（このままでは抜かれる）
  const losing = [ally('P:a', 5, 3), enemy('E:a', 5, 4)];

  it('既定は一番危険で、「なし」はない', () => {
    expect(resolveTraits({}).support).toBe('danger');
    expect(traitLevels('support')).toEqual(['near', 'danger', 'efficient']);
  });

  it.each(LEVELS)('%s: 味方が負けそうな戦いは、自分が間に合い、加われば味方より先に倒しきれるときだけ助けに行く', (level) => {
    // 騎馬（弓に強い）は 2.5 秒で着き、弓を 6.3 秒で倒しきれる（味方が倒れる 6.7 秒より先）
    expect(choice(level, losing)).toBe('E:a');
    // 槍（弓に弱い）が加わっても、弓を倒しきるのは 8.8 秒で、味方が先に倒れるので行かない（#138）
    expect(choice(level, losing, { ...self, type: 'spear' })).not.toBe('E:a');
    // 同じ戦いでも、6 マス先（着くまで 7.5 秒）なら間に合わないので行かない
    expect(choice(level, [ally('P:a', 5, 6), enemy('E:a', 5, 7)])).not.toBe('E:a');
  });

  it.each(LEVELS)('%s: 味方が負けそうでない戦いにも、戦いが終わる前に着けるなら加わる', (level) => {
    // 味方の槍が、槍に弱い騎馬と戦っている（味方が倒れるまで 15 秒、騎馬を倒しきるまで 6.7 秒）
    expect(choice(level, [ally('P:w', 5, 3), enemy('E:w', 5, 4, 1000, 'cavalry')])).toBe('E:w');
    // 7 マス先（着くまで 8.75 秒）では、戦いが終わる 6.7 秒に間に合わないので加わらない
    expect(choice(level, [ally('P:w', 5, 8), enemy('E:w', 5, 9, 1000, 'cavalry')])).not.toBe('E:w');
  });

  describe('3 つの戦い：近くで味方が勝っている戦い、自軍の本陣に近い左下の負けそうな戦い、右の負けそうな戦い', () => {
    const me = { ...self, pos: { x: 5, y: 3 } };
    // 近く：味方の槍が騎馬と戦う（味方が勝っている）。自分が着くまで約 2.1 秒
    const near = [ally('P:n', 4, 4.2), enemy('E:n', 4, 5.2, 1000, 'cavalry')];
    // 左下：味方の槍が弓（残兵 600）と戦う。自分が着くまで約 4.4 秒。弓が自軍の本陣に近い
    const left = [ally('P:l', 2, 0.7), enemy('E:l', 2, 1.7, 600)];
    // 右：味方の槍が弓（残兵 600）と戦う。自分が着くまで約 2.4 秒。弓は自軍の本陣から遠い
    const right = [ally('P:r', 7, 3.5), enemy('E:r', 7, 4.5, 600)];
    const all = [...near, ...left, ...right];

    it('近くは一番早く着ける戦い、一番危険は自軍の本陣が一番危ない戦い、一番効率は敵を倒しきるまでが一番縮む戦いを選ぶ（並び順によらない）', () => {
      for (const units of [all, [...right, ...left, ...near]]) {
        expect(choice('near', units, me)).toBe('E:n');
        expect(choice('danger', units, me)).toBe('E:l');
        expect(choice('efficient', units, me)).toBe('E:r');
      }
    });

    it('一番危険は、味方が負けそうな戦いがなければ、近い戦いを選ぶ', () => {
      expect(choice('danger', near, me)).toBe('E:n');
    });

    it('すでに援護に向かっている味方を数える：その味方で足りる戦いは、危険でも効率でも後回しにする', () => {
      // 左下の弓へ向かっている騎馬（あと 0.25 秒で着く）がいると、左下の味方は倒れずに済むので、一番危険は右を選ぶ
      const toLeft = ally('P:h', 2.8, 2.6, 1000, 'cavalry', { engaged: false, aim: 'support', target: 'E:l' });
      expect(choice('danger', [...all, toLeft], me)).toBe('E:r');
      // 右の弓へ向かっている騎馬（あと 1 秒で着く）がいると、自分が加わっても縮む時間が小さいので、一番効率は左下を選ぶ
      const toRight = ally('P:h', 8, 3, 1000, 'cavalry', { engaged: false, aim: 'support', target: 'E:r' });
      expect(choice('efficient', [...all, toRight], me)).toBe('E:l');
      // 援護ではなく、ほかの狙いで動いている味方は数えない
      expect(choice('danger', [...all, { ...toLeft, aim: 'raid' }], me)).toBe('E:l');
    });

    it('援護に向かっている味方のうち、自分より遅く着く味方は数えない：同じ戦いへ向かった部隊のうち、早く着く部隊は向かい続ける（#178）', () => {
      // 左下の弓へ、自分（着くまで約 4.4 秒）より遠くの騎馬が向かっていても、自分は左下へ向かう
      const slow = ally('P:h', 0.5, 6, 1000, 'cavalry', { engaged: false, aim: 'support', target: 'E:l' });
      expect(choice('danger', [...all, slow], me)).toBe('E:l');
      // 逆に、遅く着く側から見ると、早く着く部隊を数える。(2, 6.5) で下を向く騎馬は、ひとりなら左下へ向かう（着くまで約 4.75 秒）。
      // 左下の弓へ、それより早く着く自分（約 4.4 秒）が向かっていると、左下は足りているとみなして別の戦いを選ぶ
      const slowSelf = { ...self, id: 'P:h', pos: { x: 2, y: 6.5 }, heading: -Math.PI / 2 };
      expect(choice('danger', all, slowSelf)).toBe('E:l');
      const meToLeft = ally('P:me', me.pos.x, me.pos.y, 1000, 'cavalry', { engaged: false, aim: 'support', target: 'E:l', heading: Math.atan2(1.7 - 3, 2 - 5) });
      expect(choice('danger', [...all, meToLeft], slowSelf)).not.toBe('E:l');
    });

    it('遅く着く味方も、自分が加われば救えるかの判定には入れる：2 部隊で行けば救える戦いを、早く着く部隊が捨てない（PR #179 のレビュー）', () => {
      // 味方の槍が弓と戦い、負けそう。槍 2 部隊（A は B より少し近い）は、ひとりずつでは救えないが、2 部隊なら救える
      const fight = [ally('P:x', 5, 3), enemy('F1', 5, 4)];
      const a = { ...self, id: 'P:A', type: 'spear' as const, pos: { x: 5, y: 5.5 }, heading: -Math.PI / 2 };
      const b = { ...self, id: 'P:B', type: 'spear' as const, pos: { x: 5.5, y: 6.5 }, heading: -Math.PI / 2 };
      const toF1 = (u: UnitView): UnitView => ({ ...u, aim: 'support', target: 'F1' });
      expect(choice('danger', fight, a)).toBe('raid');
      expect(choice('danger', fight, b)).toBe('raid');
      expect(choice('danger', [...fight, toF1(b)], a)).toBe('F1');
      expect(choice('danger', [...fight, toF1(a)], b)).toBe('F1');
    });

    it('一番効率は、敵の横や後ろから当たれる戦いほど縮む時間が大きいとみなす（角度別ダメージ）', () => {
      // 左下と右を、どちらも自分から同じくらいの距離に置き、右の弓だけ、自分に背を向ける（上を向く）
      const a = [ally('P:a', 3, 4.5), enemy('E:a', 3, 3.5, 600)];
      const b = [ally('P:b', 7, 4.5), { ...enemy('E:b', 7, 3.5, 600), heading: Math.PI / 2 }];
      const ahead = { ...self, pos: { x: 5, y: 1.5 } };
      expect(choice('efficient', [...a, ...b], ahead)).toBe('E:b');
      expect(choice('efficient', [...b, ...a], ahead)).toBe('E:b');
    });
  });

  it('向かう敵は、味方に一番ダメージを与えている敵', () => {
    // 味方の槍（残兵 800）が、騎馬（槍に与えるのは毎秒 67）と弓（毎秒 150）の 2 部隊に挟まれている。どちらも自分から同じ距離
    const units = [ally('P:a', 5, 3, 800), enemy('E:c', 4.2, 3.6, 150, 'cavalry'), enemy('E:a', 5.8, 3.6, 150)];
    expect(choice('danger', units)).toBe('E:a');
    expect(choice('danger', [units[0], units[2], units[1]])).toBe('E:a');
  });

  it('ダメージを分ける方式なら、向かう敵は、分けたあとのダメージが一番大きい敵にする（PR #213 のレビュー）', () => {
    // 弓 E:a は味方 3 部隊と接敵しているので、P:a に与えるのは毎秒 150÷3＝50。騎馬 E:c は P:a だけと接敵していて、毎秒 67
    const units = [
      ally('P:a', 5, 3, 800), ally('P:b', 6.5, 3.8), ally('P:c', 6.1, 4.6),
      enemy('E:a', 5.6, 3.8, 300), enemy('E:c', 4.4, 3.8, 600, 'cavalry'),
    ];
    expect(choice('danger', units)).toBe('E:c');
  });

  it('ダメージを分ける方式なら、2 部隊に挟まれた味方の反撃を半分に見積もり、全員へなら間に合う戦いでも、間に合わなければ行かない（#211）', () => {
    // 上と同じ形で、敵の残兵が 300。全員へなら味方が倒れる前に倒しきれるが、分けると倒しきれない
    const units = [ally('P:a', 5, 3, 800), enemy('E:c', 4.2, 3.6, 300, 'cavalry'), enemy('E:a', 5.8, 3.6, 300)];
    const aim = (damageMode: 'split' | 'all') => general.decide(battlefieldViewFor(self, [self, ...units], {
      time: 40, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({}), sightRange: 20,
      goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, combat: combatRulesOf(makeConfig({ damageMode })),
    }))?.aim;
    expect(aim('all')).toBe('support');
    expect(aim('split')).not.toBe('support');
  });

  it('ダメージの与え方が「一人だけ」なら、味方に接していても、別の味方を攻撃している敵には向かわない（#139 のレビュー）', () => {
    // 弓 E:x は味方の槍 P:a にも接しているが、より近い味方の騎馬 P:b を攻撃しているとみなす。P:a を攻撃しているのは騎馬 E:c だけ
    const me = { ...self, type: 'spear' as const, pos: { x: 5, y: 1.5 } };
    const units = [ally('P:a', 5, 3), ally('P:b', 6.5, 4, 1000, 'cavalry'), enemy('E:c', 5, 3.9, 1000, 'cavalry'), enemy('E:x', 5.8, 3.6)];
    for (const level of LEVELS) {
      const order = general.decide(battlefieldViewFor(me, [me, ...units], {
        time: 40, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ support: level }), sightRange: 20,
        goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, combat: combatRulesOf(makeConfig({ damageMode: 'single' })),
      }));
      expect(order?.aim === 'support' && order.intent.kind === 'attack' && order.intent.target, level).not.toBe('E:x');
    }
  });

  it('自分が交戦中なら、助けが要る味方がいても助けに行かない', () => {
    for (const level of LEVELS) expect(choice(level, losing, { ...self, engaged: true }), level).not.toBe('E:a');
  });

  describe('自軍の本陣へ向かう敵（#176）：攻勢の部隊は、本陣に着く前に追いつけるなら止めに戻る', () => {
    // 自分は (5, 4) で敵の本陣の方（上）を向いて進む。敵の騎馬は右上 (8, 5) から自軍の本陣 (5, 0) へまっすぐ進んでいる
    const me = { ...self, pos: { x: 5, y: 4 } };
    const toward = (from: { x: number; y: number }, to: { x: number; y: number }) => Math.atan2(to.y - from.y, to.x - from.x);
    const runner = (id: string, x: number, y: number, extra: Partial<UnitView> = {}): UnitView =>
      ({ ...enemy(id, x, y, 1000, 'cavalry'), engaged: false, moving: true, heading: toward({ x, y }, { x: 5, y: 0 }), ...extra });
    const intruder = runner('E:i', 8, 5);

    it.each(LEVELS)('%s: 追いつけるなら向かい、追いつけない・本陣へ向かっていない・止まっている敵には向かわない', (level) => {
      expect(choice(level, [intruder], me)).toBe('E:i');
      // 自分が敵の本陣の近く (5, 9) にいると、敵が本陣に着く前に追いつけない
      expect(choice(level, [intruder], { ...me, pos: { x: 5, y: 9 } })).toBe('raid');
      // 本陣から離れていく敵・止まっている敵は、本陣へ向かう敵ではない
      expect(choice(level, [{ ...intruder, heading: Math.PI / 2 }], me)).toBe('raid');
      expect(choice(level, [{ ...intruder, moving: false }], me)).toBe('raid');
    });

    it('本陣までの道に、敵を止める味方がいる敵は数えない（その味方とぶつかる）', () => {
      // 敵の道の途中 (6.5, 2.5) に、交戦していない味方の槍がいる
      const guard = ally('P:g', 6.5, 2.5, 1000, 'spear', { engaged: false });
      for (const level of LEVELS) expect(choice(level, [intruder, guard], me), level).toBe('raid');
    });

    it('守勢の部隊は、本陣へ向かう敵を援護では追わない（迎撃の距離で迎え撃つ）', () => {
      // 迎撃「慎重」（2 マス）の外にいる敵
      expect(choice('danger', [intruder], { ...me, pos: { x: 5, y: 2 } }, { protect: 'near' }, DEFENSE)).toBe('post');
    });

    it('一番危険は、本陣へ向かう敵と味方の負けそうな戦いを、敵が本陣に迫るまでの時間で比べる', () => {
      // 敵の本陣の近くで負けそうな戦い（味方が倒れるまで 6.7 秒＋敵が本陣まで約 10 秒）より、本陣へ向かう敵（本陣まで約 6 秒）が先
      const farFight = [ally('P:f', 3, 6), enemy('E:f', 3, 7)];
      expect(choice('danger', [...farFight, intruder], me)).toBe('E:i');
      // 自軍の本陣のすぐ前で負けそうな戦い（倒れるまで 3.3 秒＋本陣の円まで約 2.5 秒）は、本陣へ向かう敵より危ない
      const baseFight = [ally('P:b', 4, 1.8, 500), enemy('E:b', 4, 2.8, 300)];
      expect(choice('danger', [...baseFight, intruder], me)).toBe('E:b');
    });

    it('一番効率は、追いつける本陣へ向かう敵を、ほかの戦いより先にする（自分が行かなければ誰も倒さない）', () => {
      const winning = [ally('P:w', 4, 5), enemy('E:w', 4, 6, 1000, 'cavalry')];
      expect(choice('efficient', [...winning, intruder], me)).toBe('E:i');
      expect(choice('near', [...winning, intruder], me)).toBe('E:w');
    });

    it('すでに援護で向かっている味方が、自分より早く着く敵は、その味方に任せる', () => {
      const chaser = (x: number, y: number) => ally('P:c', x, y, 1000, 'cavalry', { engaged: false, aim: 'support', target: 'E:i' });
      // 敵のすぐそば (7.5, 4) の味方が追っていれば任せる
      expect(choice('danger', [intruder, chaser(7.5, 4)], me)).toBe('raid');
      // 自分より遠い (1, 8) の味方が追っていても、自分が向かう
      expect(choice('danger', [intruder, chaser(1, 8)], me)).toBe('E:i');
    });

    it('自分と、援護で向かう味方を、同じ見積もりで比べる：同じくらい早く追いつける 2 部隊は、任せ合わずにどちらも追う（PR #177 のレビュー）', () => {
      // 敵の騎馬が真上 (5, 7.6) から自軍の本陣へ下りてくる。自分 (3, 4) と味方 (7, 4) は左右対称の位置で、
      // どちらも敵の今の位置ではなく、追いつく地点のあたり (5, 5) を向いている（敵の今の位置へは、どちらも少し回る）
      const runnerDown = runner('E:d', 5, 7.6);
      const a = { ...me, pos: { x: 3, y: 4 }, heading: toward({ x: 3, y: 4 }, { x: 5, y: 5 }) };
      const b = ally('P:b', 7, 4, 1000, 'cavalry', { engaged: false, aim: 'support', target: 'E:d', heading: toward({ x: 7, y: 4 }, { x: 5, y: 5 }) });
      expect(choice('danger', [runnerDown, b], a)).toBe('E:d');
    });

    it('一番効率で、本陣へ向かう敵どうしを比べるときは、左右で対称な場面なら残兵の少ない敵を選ぶ（当たる向きが左右で偏らない。PR #177 のレビュー）', () => {
      const ahead = { ...self, pos: { x: 5, y: 2.5 } };
      for (const [weakX, strongX] of [[0.5, 9.5], [9.5, 0.5]]) {
        const weak = { ...runner('E:w', weakX, 3), strength: 900 };
        const strong = runner('E:s', strongX, 3);
        expect(choice('efficient', [weak, strong], ahead), `${weakX}`).toBe('E:w');
        expect(choice('efficient', [strong, weak], ahead), `${weakX}`).toBe('E:w');
      }
    });
  });

  it('援護は基本の狙いより先に考える。守勢の部隊にも効く（型で縛らない）', () => {
    expect(choice('danger', [])).toBe('raid');
    // 守勢の部隊は、迎撃を「慎重」（2 マス）にして、3 マス先の弓を迎え撃たない場面で確かめる
    expect(choice('danger', [], self, { protect: 'near' }, DEFENSE)).toBe('post');
    expect(choice('danger', losing, self, { protect: 'near' }, DEFENSE)).toBe('E:a');
  });
});


describe('作戦「守勢」と個性「迎撃」（#126・#133）', () => {
  // 自軍の本陣（5, 0）から 2 マスに置いた（そこが持ち場の）槍隊
  const self: UnitView = {
    id: 'P:s', side: 'player', type: 'spear', pos: { x: 5, y: 2 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const enemy = (id: string, x: number, y: number): UnitView => ({ ...self, id, side: 'enemy', pos: { x, y } });
  type Level = TraitLevel<'protect'>;
  const decide = (level: Level, enemies: UnitView[], opts: { base?: TraitSetup; operation?: Operation; me?: UnitView; time?: number; sightRange?: number } = {}) => {
    const me = opts.me ?? self;
    return general.decide(battlefieldViewFor(me, [me, ...enemies], {
      time: opts.time ?? 40, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...opts.base, protect: level }),
      // 持ち場は (5, 2)（置いた位置。#206）
      operation: opts.operation ?? DEFENSE, sightRange: opts.sightRange ?? 20, post: self.pos,
      goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } },
    }));
  };
  const choice = (...args: Parameters<typeof decide>) => {
    const order = decide(...args);
    return [order?.aim, order?.intent.kind === 'attack' && order.intent.target];
  };
  // 自分（持ち場 (5, 2)）からの距離が 1.8・2.5・4・4.5・7 マスの敵
  const at18 = enemy('E:18', 5, 3.8);
  const at25 = enemy('E:25', 7.5, 2);
  const at4 = enemy('E:4', 9, 2);
  const at45 = enemy('E:45', 9.5, 2);
  const at7 = enemy('E:7', 5, 9);

  it('迎撃の段階ごとに、見えている敵が自分からその距離に入ったら迎え撃ちに出る（慎重 2・標準 3・積極 4）', () => {
    expect(PROTECT_RANGE).toEqual({ near: 2, normal: 3, early: 4 });
    // 自分から 7 マスの敵
    expect(choice('near', [at7])).toEqual(['post', false]);
    expect(choice('normal', [at7])).toEqual(['post', false]);
    expect(choice('early', [at7])).toEqual(['post', false]);
    // 自分から 4.5 マスの敵（積極の 4 マスの外）
    expect(choice('early', [at45])).toEqual(['post', false]);
    // 自分から 4 マスの敵（積極の境目。境目を含む）
    expect(choice('normal', [at4])).toEqual(['post', false]);
    expect(choice('early', [at4])).toEqual(['defend', 'E:4']);
    // 自分から 2.5 マスの敵
    expect(choice('near', [at25])).toEqual(['post', false]);
    expect(choice('normal', [at25])).toEqual(['defend', 'E:25']);
    // 自分から 1.8 マスの敵
    expect(choice('near', [at18])).toEqual(['defend', 'E:18']);
  });

  it('迎撃の距離は、本陣からではなく自分から測る（#135）', () => {
    // 本陣から 2.8 マスで、自分から 3.44 マスの敵：本陣からは標準の 3 マスの中だが、自分からは 3 マスの外なので出ない
    expect(choice('normal', [enemy('E:side', 2.2, 0)])).toEqual(['post', false]);
    // 本陣から 4.8 マスで、自分から 2.8 マスの敵：本陣からは遠いが、自分からは 3 マスの中なので出る
    expect(choice('normal', [enemy('E:front', 5, 4.8)])).toEqual(['defend', 'E:front']);
  });

  it('持ち場で待つ間は、見えている敵のうち自分に一番近い敵を向く相手にする。見えている敵がいなければ、前を向く（#135・#206）', () => {
    // 4.5 マスの敵（積極でも迎え撃たない）と、7 マスの敵
    expect(decide('early', [at7, at45])).toMatchObject({ aim: 'post', intent: { kind: 'hold', face: 'E:45' } });
    // 索敵範囲（4 マス）の外の敵には向かず、前を向く
    expect(decide('early', [at45], { sightRange: 4 })?.intent).toEqual({ kind: 'hold', front: true });
    // 持ち場が後ろにあれば、向く相手の方を向いたまま下がって戻る（敵に背を向けない）
    expect(decide('normal', [at45], { me: { ...self, pos: { x: 5, y: 4 } } })?.intent).toEqual({ kind: 'backstep', point: { x: 5, y: 2 }, face: 'E:45' });
  });

  it('持ち場で待つ部隊は、敵が見えてから、その場にとどまったまま、向く相手の方へ移動と同じ速さで向きを変える（#135）', () => {
    // 敵は右の端を下りてきて、自分から 3.5 マス右（8.5, 2）で止まる。止まる地点で初めて索敵 近距離（3.5 マス）に入り、
    // 迎撃 標準（3 マス）には入らない
    const r = runBattle({
      player: soloArmy([{ id: 'g', type: 'spear', pos: { x: 5, y: 2 }, commanderId: G, operation: DEFENSE }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 8.5, y: 8 }, path: [{ x: 8.5, y: 2 }], reaction: 'hold' }]),
    }, makeConfig({ timeLimit: 12 }), COMMANDERS);
    const frameAt = (time: number) => r.frames.find((f) => f.time >= time - 1e-9)!;
    const me = (time: number) => frameAt(time).units.find((u) => u.id === 'P:g')!;
    const enemyY = (time: number) => frameAt(time).units.find((u) => u.id === 'E:e')!.y;
    // 敵が止まる（見える）までは、敵の本陣の方（上）を向いたまま
    const seen = r.frames.find((f) => f.units.find((u) => u.id === 'E:e')!.y <= 2 + 1e-9)!.time;
    expect(enemyY(seen - 0.5)).toBeGreaterThan(2);
    expect(me(seen - 0.05).heading).toBeCloseTo(Math.PI / 2);
    // 見えたあとの判断から回り始め、90° 回るには 1.25 秒かかる（移動と同じ速さ）。回り終えたら、敵（右）を向いたまま
    expect(me(seen + 2).heading).toBeCloseTo(0);
    expect(me(12).heading).toBeCloseTo(0);
    for (const frame of r.frames) expect(frame.units.find((u) => u.id === 'P:g')).toMatchObject({ x: 5, y: 2 });
    expect(r.events.some((ev) => ev.kind === 'order' && ev.aim === 'defend')).toBe(false);
  });

  it('迎え撃つ敵がいなければ、持ち場で待つ（離れていれば持ち場へ戻る。後ろへは前を向いたまま下がり、前・横へはふつうに進む。#206）', () => {
    expect(decide('normal', [])).toMatchObject({ aim: 'post', intent: { kind: 'hold', front: true } });
    // 持ち場に着いたとみなす 0.1 マスの中
    expect(decide('normal', [], { me: { ...self, pos: { x: 5.05, y: 2.05 } } })).toMatchObject({ aim: 'post', intent: { kind: 'hold', front: true } });
    expect(decide('normal', [], { me: { ...self, pos: { x: 5, y: 4 } } })).toMatchObject({ aim: 'post', intent: { kind: 'backstep', point: { x: 5, y: 2 }, front: true } });
    expect(decide('normal', [], { me: { ...self, pos: { x: 5, y: 1 } } })).toMatchObject({ aim: 'post', intent: { kind: 'move', point: { x: 5, y: 2 } } });
    expect(decide('normal', [], { me: { ...self, pos: { x: 7, y: 2 } } })).toMatchObject({ aim: 'post', intent: { kind: 'move', point: { x: 5, y: 2 } } });
  });

  it('当てはまる敵が複数なら、自分に一番近い敵を迎え撃つ', () => {
    expect(choice('early', [at4, at25])).toEqual(['defend', 'E:25']);
    expect(choice('early', [at25, at4])).toEqual(['defend', 'E:25']);
  });

  it('見えていない敵には出ない（迎撃の距離に入っていても、索敵範囲の外の敵には出ない）', () => {
    // 自分から 4 マス（積極の距離の境目）の敵
    expect(choice('early', [at4], { sightRange: 3.9 })).toEqual(['post', false]);
    expect(choice('early', [at4], { sightRange: 4 })).toEqual(['defend', 'E:4']);
  });

  it('攻勢の部隊は、どの段階でも止めに戻らない', () => {
    const attacker: UnitView = { ...self, pos: { x: 5, y: 4 } };
    for (const level of traitLevels('protect')) {
      expect(choice(level, [at18, at25], { operation: 'offense', me: attacker })).toEqual(['raid', false]);
    }
    // 攻勢の部隊は、見えている敵の方へ先に向く待ち方をしない（#135）
    expect(decide('normal', [at45], { operation: 'offense', me: attacker })?.intent).not.toMatchObject({ kind: 'hold' });
  });

  it('迎え撃ちは、援護より先に選ぶ（同じ点数で、優先順が先頭）', () => {
    expect(AIM_PRIORITY).toEqual(['defend', 'support', 'post', 'attack', 'favorable', 'even', 'halt', 'lure', 'objective', 'raid']);
    // 騎馬の守勢の部隊。左で味方の槍が弓と戦い、救援が要る（弓は自分から 2.2 マスで、迎撃「慎重」の 2 マスの外）
    const rider = { ...self, type: 'cavalry' as const };
    const ally: UnitView = { ...self, id: 'P:a', pos: { x: 3, y: 2 }, engaged: true };
    const archer: UnitView = { ...enemy('E:a', 3, 3), type: 'archer', engaged: true };
    const opts = { me: rider, base: { support: 'danger' } as TraitSetup };
    expect(choice('near', [ally, archer], opts)).toEqual(['support', 'E:a']);
    // 自分から 1.8 マスに入った敵がいれば、迎え撃ちを先にする
    expect(choice('near', [ally, archer, at18], opts)).toEqual(['defend', 'E:18']);
  });
});

describe('索敵範囲（#125）：武将は、見えている敵に対してだけ考えて動く', () => {
  const ranges = makeConfig().sightRange;
  const self: UnitView = {
    id: 'P:me', side: 'player', type: 'spear', pos: { x: 5, y: 3 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const unit = (id: string, side: 'player' | 'enemy', type: UnitView['type'], x: number, y: number, extra: Partial<UnitView> = {}): UnitView =>
    ({ ...self, id, side, type, pos: { x, y }, ...extra });
  const view = (units: UnitView[], traits: TraitSetup, me: UnitView = self, operation?: Operation) => {
    const resolved = resolveTraits(traits);
    return battlefieldViewFor(me, [me, ...units], {
      time: 40, fieldSize: 10, reactionRadius: 1.5, traits: resolved, operation, sightRange: ranges[resolved.sight],
      goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } },
    });
  };

  it('武将に渡す敵は、索敵範囲（境目を含む）の中の敵だけ。味方は、遠くても渡す', () => {
    const edge = unit('E:edge', 'enemy', 'spear', 5, 3 + ranges.r2);
    const beyond = unit('E:beyond', 'enemy', 'spear', 5, 3 + ranges.r2 + 0.01);
    const ally = unit('P:far', 'player', 'spear', 9, 9.5);
    const v = view([edge, beyond, ally], {});
    expect(v.sightRange).toBe(ranges.r2);
    expect(v.enemies.map((e) => e.id)).toEqual(['E:edge']);
    expect(v.allies.map((a) => a.id)).toEqual(['P:far']);
    expect(view([edge, beyond], { sight: 'r3' }).enemies.map((e) => e.id)).toEqual(['E:edge', 'E:beyond']);
  });

  it('援護：救援が要る味方の相手の敵が見えていなければ助けに行かず、見えていれば助けに行く', () => {
    // 味方の槍は 2.9 マス先で、槍に強い弓と戦っている（味方の様子は分かるが、3.8 マス先の弓は近距離の 3.5 マスでは見えない）
    const rider = { ...self, type: 'cavalry' as const };
    const ally = unit('P:ally', 'player', 'spear', 5, 5.9, { engaged: true, contacted: true });
    const archer = unit('E:a', 'enemy', 'archer', 5, 6.8, { engaged: true, contacted: true, strength: 700 });
    expect(general.decide(view([ally, archer], { support: 'danger', sight: 'r2' }, rider))?.aim).toBe('raid');
    expect(general.decide(view([ally, archer], { support: 'danger', sight: 'r3' }, rider))).toMatchObject({ aim: 'support', intent: { kind: 'attack', target: 'E:a' } });
  });

  it('迎撃：本陣に迫った敵でも、見えていなければ迎え撃たず、見えていれば迎え撃つ', () => {
    // 守勢の自分は、本陣から 2 マスの持ち場。右の敵は、本陣から 3.74 マス（迎撃「3」の 4 マスの中）で、自分から 3.74 マス（2 の 3.5 マスには見えない）
    const post: UnitView = { ...self, pos: { x: 5, y: 2 } };
    const far = unit('E:far', 'enemy', 'cavalry', 8.6, 1);
    expect(general.decide(view([far], { protect: 'early', sight: 'r2' }, post, 'defense'))?.aim).toBe('post');
    expect(general.decide(view([far], { protect: 'early', sight: 'r3' }, post, 'defense'))).toMatchObject({ aim: 'defend', intent: { kind: 'attack', target: 'E:far' } });
  });

  it('見えていない、道をふさぐ敵は、道を選ぶときに数えない', () => {
    // まっすぐの道の右寄り、3.89 マス先の敵（2 の 3.5 マスには見えず、3 の 4 マスには見える）
    const blocker = unit('E:b', 'enemy', 'spear', 6.2, 6.7);
    expect(general.decide(view([blocker], { sight: 'r2' }))?.intent).toEqual({ kind: 'goal' });
    expect(general.decide(view([blocker], { sight: 'r3' }))?.intent).toEqual({ kind: 'move', point: { x: 4.5, y: 6.7 } });
  });
});

describe('15 マスの盤面で、ふさがれた道を左右どちらでもよける（PR #204 のレビュー）', () => {
  // 盤面の広さによる違いを見るので、テスト用の 10 マスではなく 15 マスの盤面にする
  const cfg = makeConfig({ fieldSize: 15, deployDepth: 15 });
  const run = (mirror: boolean) => {
    const x = (value: number) => (mirror ? cfg.fieldSize - value : value);
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'cavalry', pos: { x: x(11.5), y: 1 }, commanderId: G }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: x(9.5), y: 5 }, reaction: 'hold' }]),
    };
    const r = runBattle(setup, cfg, COMMANDERS);
    return { winner: r.winner, reason: r.reason, time: r.time };
  };

  it('盤面の右側（x > 10）でも、左右を反転した配置と同じく、よけて敵の本陣に着く', () => {
    expect(run(false)).toEqual(run(true));
    expect(run(false)).toMatchObject({ winner: 'player', reason: 'goal' });
  });
});

describe('指示「目標」（#148）：攻勢の部隊が、敵の本陣の周りの地点を経由して攻め込む', () => {
  const ENEMY_GOAL = { x: 5, y: 10 };
  const self: UnitView = {
    id: 'P:me', side: 'player', type: 'cavalry', pos: { x: 5, y: 2 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const decide = (
    objective: Objective,
    { me = self, operation = 'offense' as Operation, objectiveReached = false, traits = {} as TraitSetup, units = [] as UnitView[] } = {},
  ) => general.decide(battlefieldViewFor(me, [me, ...units], {
    time: 0, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits(traits), sightRange: 3.5, operation, objective, objectiveReached,
    goals: { player: { x: 5, y: 0 }, enemy: ENEMY_GOAL },
  }));

  it('地点は、武将に見せる盤面で、ユーザーの指定どおり。本陣は地点なし', () => {
    expect(Object.fromEntries(OBJECTIVE_IDS.map((id) => [id, objectivePoint(id, ENEMY_GOAL, 10)]))).toEqual({
      base: undefined,
      left: { x: 1, y: 9 },
      right: { x: 9, y: 9 },
      front: { x: 5, y: 7 },
      frontLeft: { x: 1, y: 7 },
      frontRight: { x: 9, y: 7 },
      slip: undefined,
    });
  });

  it('横のずれは、敵の本陣から盤面の端までの 8 割。15 マスの盤面では 6 マスで、端から 1.5 マス内側（#203）', () => {
    expect(Object.fromEntries(OBJECTIVE_IDS.map((id) => [id, objectivePoint(id, { x: 7.5, y: 15 }, 15)]))).toEqual({
      base: undefined,
      left: { x: 1.5, y: 14 },
      right: { x: 13.5, y: 14 },
      front: { x: 7.5, y: 12 },
      frontLeft: { x: 1.5, y: 12 },
      frontRight: { x: 13.5, y: 12 },
      slip: undefined,
    });
  });

  it('本陣以外では、地点へ向かい、そのまま敵の本陣へ進み続ける（反応は「通り抜ける」）', () => {
    expect(decide('left')).toEqual({ aim: 'objective', intent: { kind: 'move', point: { x: 1, y: 9 } }, path: [{ x: 1, y: 9 }, ENEMY_GOAL], reaction: 'pass' });
  });

  it('本陣（既定）と、地点に着いたあとは、敵の本陣を目指す', () => {
    expect(decide('base')).toEqual({ aim: 'raid', intent: { kind: 'goal' }, path: [ENEMY_GOAL], reaction: 'pass' });
    expect(decide('left', { objectiveReached: true })?.aim).toBe('raid');
  });

  it('地点への道が見えている敵にふさがれていれば、少しの回り道で避ける', () => {
    const blocker: UnitView = { id: 'E:b', side: 'enemy', type: 'spear', pos: { x: 6.2, y: 5 }, heading: -Math.PI / 2, strength: 1000, engaged: false, contacted: false, moving: false };
    const order = decide('front', { units: [blocker] });
    expect(order?.aim).toBe('objective');
    expect(order?.intent.kind).toBe('move');
    // 横にずらした経由点（ふさぐ敵の高さで、ふさがれていない一番短い道）
    const via = order?.intent.kind === 'move' ? order.intent.point : undefined;
    expect(via).toEqual({ x: 4.5, y: 5 });
    expect(order?.path).toEqual([via, { x: 5, y: 7 }, ENEMY_GOAL]);
  });

  describe('すり抜け（#212）', () => {
    const fighter = (id: string, side: Side, x: number, y: number, engaged = true): UnitView => ({
      id, side, type: 'spear', pos: { x, y }, heading: side === 'player' ? Math.PI / 2 : -Math.PI / 2, strength: 1000, engaged, contacted: engaged, moving: !engaged,
    });
    // 目の前で、味方と敵が戦っている
    const front = [fighter('P:a', 'player', 5, 3.5), fighter('E:a', 'enemy', 5, 4.5)];
    /** 点 p から、自分の位置と経路を結んだ道までの距離 */
    const clearance = (p: { x: number; y: number }, path: { x: number; y: number }[]) => {
      let from = self.pos;
      let best = Infinity;
      for (const to of path) {
        for (let i = 0; i <= 100; i++) best = Math.min(best, dist(p, { x: from.x + ((to.x - from.x) * i) / 100, y: from.y + ((to.y - from.y) * i) / 100 }));
        from = to;
      }
      return best;
    };

    it('道が空いていれば、地点を経由せずに敵の本陣へ向かう', () => {
      expect(decide('slip')).toEqual({ aim: 'raid', intent: { kind: 'goal' }, path: [ENEMY_GOAL], reaction: 'pass' });
    });

    it('味方の戦いを助けに行かず、接敵しない幅を空けて脇を抜ける（目標が本陣なら助けに行く）', () => {
      expect(decide('base', { units: front })?.aim).toBe('support');
      const order = decide('slip', { units: front });
      expect(order).toMatchObject({ aim: 'raid', intent: { kind: 'move' }, reaction: 'pass' });
      expect(order?.path).toHaveLength(2);
      expect(order?.path.at(-1)).toEqual(ENEMY_GOAL);
      expect(clearance(front[0].pos, order!.path)).toBeGreaterThanOrEqual(0.7 - 1e-3);
      expect(clearance(front[1].pos, order!.path)).toBeGreaterThanOrEqual(1.1 - 1e-3);
    });

    it.each([14, 14.5])('先頭が本陣の前の守備（y = %s）と戦っているあいだに、後ろの部隊が脇を抜けて本陣に着く（PR #215 のレビュー）', (y) => {
      const unit = (id: string, at: number) => ({ id, type: 'spear' as const, pos: { x: 7.5, y: at }, commanderId: G, objective: 'slip' as const });
      const result = runBattle({
        player: soloArmy([unit('first', 3), unit('second', 1.5)]),
        enemy: soloArmy([{ id: 'guard', type: 'spear', pos: { x: 7.5, y }, commanderId: G, operation: 'defense' }]),
      }, makeFieldConfig(), COMMANDERS);
      expect(result).toMatchObject({ winner: 'player', reason: 'goal' });
      expect(result.events.some((e) => e.kind === 'contact' && [e.a, e.b].includes('P:first'))).toBe(true);
      expect(result.events.some((e) => e.kind === 'contact' && [e.a, e.b].includes('P:second'))).toBe(false);
    });

    it('自軍の本陣へ向かう敵は、止めに戻る', () => {
      expect(decide('slip', { units: [fighter('E:b', 'enemy', 4, 4, false)].map((u) => ({ ...u, heading: Math.atan2(-4, 1) })) })).toMatchObject({ aim: 'support', intent: { kind: 'attack', target: 'E:b' } });
    });

    it('地点がないので、索敵時は、指示が「軽視」のときだけ効く', () => {
      expect(traitInEffect(resolveTraits({ onSight: 'attack' }), 'offense', 'onSight', 'slip')).toBe(false);
      expect(traitInEffect(resolveTraits({ onSight: 'attack', orders: 'disregard' }), 'offense', 'onSight', 'slip')).toBe(true);
    });
  });

  it('守勢の部隊には効かない', () => {
    expect(decide('left', { operation: 'defense' })?.aim).toBe('post');
  });

  it.each(['player', 'enemy'] as const)('%s の部隊は、画面の左右どおりの地点を経由して、敵の本陣に着く', (side) => {
    // 敵の本陣は、プレイヤーなら (5, 10)、敵なら (5, 0)。どちらの軍でも、左の地点は x = 1（画面の左）で、敵の本陣の 1 マス手前
    const pointY = side === 'player' ? 9 : 1;
    const unit = { id: 'me', type: 'cavalry' as const, pos: { x: 5, y: side === 'player' ? 2 : 8 }, commanderId: G, objective: 'left' as const };
    const setup: BattleSetup = side === 'player'
      ? { player: soloArmy([unit]), enemy: soloArmy([{ id: 'far', type: 'spear', pos: { x: 9.5, y: 9.5 }, reaction: 'hold' }]) }
      : { player: soloArmy([{ id: 'far', type: 'spear', pos: { x: 9.5, y: 0.5 }, reaction: 'hold' }]), enemy: soloArmy([unit]) };
    const result = runBattle(setup, makeConfig(), COMMANDERS);
    const id = `${side === 'player' ? 'P' : 'E'}:me`;
    const path = result.frames.flatMap((f) => f.units.filter((u) => u.id === id));
    expect(Math.min(...path.map((u) => dist(u, { x: 1, y: pointY })))).toBeLessThanOrEqual(0.5);
    expect(result).toMatchObject({ winner: side, reason: 'goal' });
    // 地点に着いたら、敵の本陣を目指す狙いに移る（敵の軍でも着いたと分かる。#149 のレビュー）
    const aims = result.events.flatMap((e) => (e.kind === 'order' && e.unit === id ? [e.aim] : []));
    expect(aims).toEqual(['objective', 'raid']);
  });

  it('存在しない目標は、検証でエラーになる', () => {
    expect(validateArmy(soloArmy([{ id: 'u', type: 'spear', pos: { x: 5, y: 1 }, objective: 'back' as Objective }]), 'player', makeConfig()))
      .toContain('存在しない目標: u (back)');
  });
});

describe('個性「索敵時」（#157）：攻勢の部隊が、目標の地点に着くまでに敵が見えたときの動き', () => {
  const ENEMY_GOAL = { x: 5, y: 10 };
  const self: UnitView = {
    id: 'P:me', side: 'player', type: 'cavalry', pos: { x: 5, y: 2 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const enemy = (id: string, type: UnitView['type'], x: number, y: number): UnitView => ({
    id, side: 'enemy', type, pos: { x, y }, heading: -Math.PI / 2, strength: 1000, engaged: false, contacted: false, moving: false,
  });
  // 槍隊（騎馬に強い）が一番近く、弓隊（騎馬に弱い）、騎馬隊（互角）の順
  const spear = enemy('E:spear', 'spear', 5, 4);
  const archer = enemy('E:archer', 'archer', 3, 4.5);
  const cavalry = enemy('E:cavalry', 'cavalry', 7, 4.5);
  // 索敵時が効くのは指示が「軽視」の部隊なので（#172）、既定は「軽視」で見る
  const decide = (
    onSight: TraitLevel<'onSight'>,
    { units = [spear, archer, cavalry], operation = 'offense' as Operation, objective = 'base' as Objective, objectiveReached = false,
      currentAim = undefined as AimId | undefined, currentIntent = undefined as OrderIntent | undefined,
      orders = 'disregard' as TraitLevel<'orders'> } = {},
  ) => general.decide(battlefieldViewFor(self, [self, ...units], {
    time: 0, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ orders, onSight }), sightRange: 3.5, operation, objective, objectiveReached,
    goals: { player: { x: 5, y: 0 }, enemy: ENEMY_GOAL }, currentAim, currentIntent,
  }));
  const target = (order: ReturnType<typeof decide>) => (order?.intent.kind === 'attack' ? order.intent.target : undefined);

  it('既定は忠実・直進で、地点に着く前も着いたあとも、見えた敵には向かわない（#172）', () => {
    expect(resolveTraits({}).orders).toBe('faithful');
    expect(resolveTraits({}).onSight).toBe('proceed');
    for (const orders of ['faithful', 'disregard'] as const) {
      expect(decide('proceed', { orders })?.aim).toBe('raid');
      expect(decide('proceed', { orders, objective: 'left' })?.aim).toBe('objective');
      expect(decide('proceed', { orders, objective: 'left', objectiveReached: true })?.aim).toBe('raid');
    }
  });

  it.each(['attack', 'favorable', 'even', 'stop', 'lure'] as const)('%s: 軽視は、目標の地点へ向かう途中でも、着いたあとも、索敵時に従う。忠実は、地点に着くまでは地点へ向かい、着いたあとは索敵時に従う（#172）', (level) => {
    expect(decide(level, { objective: 'left' })?.aim).not.toMatch(/^(objective|raid)$/);
    expect(decide(level, { objective: 'left', objectiveReached: true })?.aim).not.toMatch(/^(objective|raid)$/);
    expect(decide(level, { orders: 'faithful', objective: 'left' })?.aim).toBe('objective');
    expect(decide(level, { orders: 'faithful', objective: 'left', objectiveReached: true })?.aim)
      .toBe(decide(level, { objective: 'left', objectiveReached: true })?.aim);
  });

  it.each(['attack', 'favorable', 'even', 'stop', 'lure'] as const)('%s: 目標が本陣の部隊は経由する地点がないので、忠実なら本陣に着くまで索敵時は効かない（#172）', (level) => {
    expect(decide(level, { orders: 'faithful' })?.aim).toBe('raid');
  });

  it('突撃は一番近い敵、有利攻は相性の良い敵、互角攻は相性が互角以上の一番近い敵へ向かう', () => {
    expect([decide('attack')?.aim, target(decide('attack'))]).toEqual(['attack', 'E:spear']);
    expect([decide('favorable')?.aim, target(decide('favorable'))]).toEqual(['favorable', 'E:archer']);
    // 互角以上なら、一番近い槍隊（相性が悪い）を飛ばして、騎馬隊（互角）へ向かう
    expect(target(decide('even', { units: [spear, cavalry] }))).toBe('E:cavalry');
  });

  it('向かう相手がいなければ（有利攻で、相性の悪い敵しか見えない）、目標へ進む', () => {
    expect(decide('favorable', { units: [spear] })?.aim).toBe('raid');
    expect(decide('even', { units: [spear] })?.aim).toBe('raid');
  });

  it('向かっている敵が見えている間は、より近い敵が現れても、その敵を追い続ける', () => {
    const order = decide('attack', { currentAim: 'attack', currentIntent: { kind: 'attack', target: 'E:cavalry' } });
    expect(target(order)).toBe('E:cavalry');
  });

  it('静観は、一番近い敵の方を向いてその場で止まる', () => {
    expect(decide('stop')).toEqual({ aim: 'halt', intent: { kind: 'hold', face: 'E:spear' }, path: [], reaction: 'hold' });
  });

  it.each(['attack', 'favorable', 'even', 'stop'] as const)('%s: 敵が見えていなければ目標へ進む', (level) => {
    expect(decide(level, { units: [] })?.aim).toBe('raid');
    expect(decide(level, { units: [], objective: 'left' })?.aim).toBe('objective');
  });

  it.each([['attack', 'attack'], ['favorable', 'favorable'], ['even', 'even'], ['stop', 'halt']] as const)('%s: 目標の地点に着いたあとも効き、守勢の部隊には効かない（#170）', (level, aim) => {
    expect(decide(level, { objective: 'left', objectiveReached: true })?.aim).toBe(decide(level)?.aim);
    expect(decide(level)?.aim).toBe(aim);
    expect(decide(level, { operation: 'defense' })?.aim).not.toMatch(/^(attack|favorable|even|halt)$/);
  });

  it('指示は攻勢で索敵時が「直進」以外の部隊に、索敵時は攻勢で指示が「軽視」か目標が本陣以外の部隊に効く（画面の注記。#172）', () => {
    expect(traitInEffect(resolveTraits({}), 'offense', 'orders')).toBe(false);
    expect(traitInEffect(resolveTraits({ onSight: 'attack' }), 'offense', 'orders')).toBe(true);
    expect(traitInEffect(resolveTraits({ onSight: 'attack' }), 'defense', 'orders')).toBe(false);
    expect(traitInEffect(resolveTraits({}), 'offense', 'onSight')).toBe(false);
    expect(traitInEffect(resolveTraits({}), 'offense', 'onSight', 'left')).toBe(true);
    expect(traitInEffect(resolveTraits({ orders: 'disregard' }), 'offense', 'onSight')).toBe(true);
    expect(traitInEffect(resolveTraits({ orders: 'disregard' }), 'defense', 'onSight')).toBe(false);
    expect(traitInEffect(resolveTraits({}), 'defense', 'onSight', 'left')).toBe(false);
  });
});

describe('個性「索敵時」の先読み（PR #159 のレビュー）', () => {
  const self: UnitView = {
    id: 'P:me', side: 'player', type: 'cavalry', pos: { x: 5, y: 2 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const decide = (enemy: UnitView, onSight: TraitLevel<'onSight'>) => general.decide(battlefieldViewFor(self, [self, enemy], {
    time: 0, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ orders: 'disregard', onSight }), sightRange: 3.5, operation: 'offense', objective: 'base', objectiveReached: false,
    goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } },
  }));
  it.each([
    ['離れていく敵', { x: 5, y: 5 }, Math.PI / 2],
    ['横へ進む敵', { x: 6, y: 5 }, 0],
  ] as const)('%s に間に合わなくても、自軍の本陣へ引き返さず、敵の今の位置へ向かう', (_, pos, heading) => {
    const enemy: UnitView = { id: 'E:a', side: 'enemy', type: 'archer', pos, heading, strength: 1000, engaged: false, contacted: false, moving: true };
    for (const level of ['attack', 'favorable'] as const) {
      const order = decide(enemy, level);
      expect(order?.intent).toEqual({ kind: 'attack', target: 'E:a' });
      expect(order?.path, level).toEqual([pos]);
    }
  });
});

describe('索敵時の誘引（#158 で到達後の段階として作り、#170 で索敵時に移した）と、目標の地点に着いたあとの索敵時（#170）', () => {
  const ENEMY_GOAL = { x: 5, y: 10 };
  // 目標「本陣手前左」(1, 7) に着いたところ
  const self: UnitView = {
    id: 'P:me', side: 'player', type: 'cavalry', pos: { x: 1, y: 7 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const guard = (pos = { x: 4, y: 8.27 }, extra: Partial<UnitView> = {}): UnitView => ({
    id: 'E:guard', side: 'enemy', type: 'cavalry', pos, heading: -Math.PI / 2, strength: 1000, engaged: false, contacted: false, moving: false, ...extra,
  });
  const decide = (
    traits: TraitSetup,
    { me = self, units = [guard()], operation = 'offense' as Operation, objective = 'frontLeft' as Objective, objectiveReached = true,
      currentAim = undefined as AimId | undefined, currentIntent = undefined as OrderIntent | undefined } = {},
  ) => general.decide(battlefieldViewFor(me, [me, ...units], {
    // 索敵時が効くよう、指示は指定がなければ「軽視」で見る（#172）
    time: 0, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ orders: 'disregard', ...traits }), sightRange: 3.5, operation, objective, objectiveReached,
    goals: { player: { x: 5, y: 0 }, enemy: ENEMY_GOAL }, currentAim, currentIntent,
  }));
  /** 誘引の指示に添える覚え書き（見ている敵と、そのときの位置） */
  const seen = (pos = guard().pos) => ({ id: 'E:guard', at: pos });
  /** 索敵時「誘引」の部隊が、地点 (1, 7) に着く前（目標の地点の上にいるが、まだ着いたとみなされていない） */
  const lure = (opts: Parameters<typeof decide>[1] = {}) => decide({ onSight: 'lure' }, { objectiveReached: false, ...opts });
  /** 相手 at から、me の方へ d マスの地点（0.01 マスに丸める） */
  const toward = (at: { x: number; y: number }, me: { x: number; y: number }, d: number) => {
    const length = Math.hypot(me.x - at.x, me.y - at.y);
    const round = (v: number) => Math.round(v / 0.01) * 0.01;
    return { x: round(at.x + (me.x - at.x) / length * d), y: round(at.y + (me.y - at.y) / length * d) };
  };

  it('目標の地点に着いたあとは、指示によらず索敵時に従う（直進なら敵の本陣へ、互角攻なら見えている敵へ。#170・#172）', () => {
    expect(decide({ orders: 'faithful' })?.aim).toBe('raid');
    expect(decide({ orders: 'faithful', onSight: 'even' })).toMatchObject({ aim: 'even', intent: { kind: 'attack', target: 'E:guard' } });
    expect(decide({ onSight: 'even' })).toMatchObject({ aim: 'even', intent: { kind: 'attack', target: 'E:guard' } });
    expect(decide({ onSight: 'favorable' })?.aim).toBe('raid');
    expect(decide({ onSight: 'lure' })?.aim).toBe('lure');
  });

  it('誘引は、待つ敵から 2.9 マスの地点（迎撃 標準の距離の少し内側）へ近づく（3.29 マスのところから）', () => {
    const point = toward(guard().pos, self.pos, 2.9);
    expect(lure()).toEqual({ aim: 'lure', intent: { kind: 'move', point, watch: seen() }, path: [point], reaction: 'pass' });
  });

  it('止まる地点に着いたら、相手の方を向いて 1 回の判断のあいだ止まり、出てこなければ次の地点へ。一番近い地点でも出てこなければ戦う', () => {
    const at29 = toward(guard().pos, self.pos, 2.9);
    const me29 = { ...self, pos: at29 };
    expect(lure({ me: me29 })).toEqual({ aim: 'lure', intent: { kind: 'hold', point: at29, face: 'E:guard', watch: seen() }, path: [], reaction: 'pass' });
    const at19 = toward(guard().pos, at29, 1.9);
    expect(lure({ me: me29, currentAim: 'lure', currentIntent: { kind: 'hold', point: at29, face: 'E:guard', watch: seen() } })?.intent)
      .toEqual({ kind: 'move', point: at19, watch: seen() });
    const me19 = { ...self, pos: at19 };
    expect(lure({ me: me19, currentAim: 'lure', currentIntent: { kind: 'hold', point: at19, face: 'E:guard', watch: seen() } }))
      .toEqual({ aim: 'lure', intent: { kind: 'attack', target: 'E:guard' }, path: [guard().pos], reaction: 'advance' });
  });

  it('相手がこちらへ動き出したら、相手の方を向いたまま、相手から離れる向きに後退する（下がる先は、相手から 5.9 マスの地点）', () => {
    // 戦場の端から離れたところで確かめる（下がる先は戦場の中に収める）
    const me = { ...self, pos: { x: 3, y: 6 } };
    const coming = guard({ x: 5, y: 7.5 }, { moving: true, heading: Math.atan2(6 - 7.5, 3 - 5) });
    const order = lure({ me, units: [coming] });
    expect(order?.aim).toBe('lure');
    expect(order?.intent.kind).toBe('backstep');
    const point = order?.intent.kind === 'backstep' ? order.intent.point : undefined;
    expect(order?.intent).toMatchObject({ face: 'E:guard' });
    // (5, 7.5) から、こちらの向き (-0.8, -0.6) に 5.9 マス
    expect(point!.x).toBeCloseTo(0.28, 6);
    expect(point!.y).toBeCloseTo(3.96, 6);
  });

  it('前の判断から相手が動いていなければ（経路が残っていて動いているように見えても）、向かってきていないとみなし、後退をやめる（PR #165 のレビュー）', () => {
    const me = { ...self, pos: { x: 3, y: 6 } };
    const stuck = guard({ x: 5, y: 7.5 }, { moving: true, heading: Math.atan2(6 - 7.5, 3 - 5) });
    const first = lure({ me, units: [stuck] });
    expect(first?.intent.kind).toBe('backstep');
    // 相手が同じ位置のまま、次の判断：下がる先が変わらないので、止まっているとみなす
    const next = lure({ me, units: [stuck], currentAim: 'lure', currentIntent: first!.intent });
    expect(next?.aim).toBe('lure');
    expect(next?.intent.kind).not.toBe('backstep');
    // 止まる地点で待っていて、相手との距離が縮んでいなければ、止まっているとみなして次の地点へ進む
    const at29 = toward(stuck.pos, me.pos, 2.9);
    const me29 = { ...self, pos: at29 };
    const waited = lure({ me: me29, units: [stuck], currentAim: 'lure', currentIntent: { kind: 'hold', point: at29, face: 'E:guard', watch: seen(stuck.pos) } });
    expect(waited?.intent).toEqual({ kind: 'move', point: toward(stuck.pos, at29, 1.9), watch: seen(stuck.pos) });
  });

  it('選んだ相手は、前の判断の位置から実際にこちらへ近づいたかで見る。こちらを向いたまま下がる敵は向かってこない。戦場の端の近くでも、近づけば後退し続ける（PR #171 のレビュー）', () => {
    const me = { ...self, pos: { x: 3, y: 2 } };
    const facing = { moving: true, heading: Math.atan2(2 - 6, 3 - 3) };
    // こちらを向いているが、前の判断より離れた（下がっている）：向かってこないので、止まる地点へ近づく
    const backing = guard({ x: 3, y: 6 }, facing);
    expect(lure({ me, units: [backing], currentAim: 'lure', currentIntent: { kind: 'move', point: { x: 3, y: 5 }, watch: seen({ x: 3, y: 5.6 }) } })?.intent.kind).toBe('move');
    // 前の判断より 0.4 マス近づいた：下がる先が戦場の端（y = 0）で止められていても、後退する
    const chasing = guard({ x: 3, y: 5.2 }, facing);
    const order = lure({ me, units: [chasing], currentAim: 'lure', currentIntent: { kind: 'backstep', point: { x: 3, y: 0 }, face: 'E:guard', watch: seen({ x: 3, y: 5.6 }) } });
    expect(order?.intent).toMatchObject({ kind: 'backstep', point: { x: 3, y: 0 }, watch: seen({ x: 3, y: 5.2 }) });
  });

  it('次の止まる地点へ向かうあいだも相手を覚えていて、別の敵に乗り換えない（PR #171 のレビュー）', () => {
    const other = guard({ x: 2, y: 9 }, { id: 'E:other' });
    const me = { ...self, pos: { x: 3.3, y: 6 } };
    // 誘い出している相手は E:guard（覚え書き）。E:other のほうが近くても乗り換えない
    const order = lure({ me, units: [guard(), { ...other, pos: { x: 3, y: 8.5 } }], currentAim: 'lure', currentIntent: { kind: 'move', point: toward(guard().pos, me.pos, 1.9), watch: seen() } });
    expect(order?.intent).toMatchObject({ watch: { id: 'E:guard' } });
  });

  it('こちらの本陣へ向かう通りすがりの敵（向きがこちらから 30° より外れている）は、誘い出す相手にしない（PR #165 のレビュー）', () => {
    // 地点 (1, 7) の右下を、こちらの本陣へ向かって進む敵
    const passer = guard({ x: 3.5, y: 7.5 }, { moving: true, heading: Math.atan2(0 - 7.5, 3.5 - 3.5) });
    expect(lure({ units: [passer] })?.aim).toBe('objective');
    // 4 マス（迎撃の一番広い距離）より遠い敵も、こちらを向いていても相手にしない
    const far = guard({ x: 5.5, y: 7.5 }, { moving: true, heading: Math.atan2(7 - 7.5, 1 - 5.5) });
    expect(lure({ units: [far] })?.aim).toBe('objective');
  });

  it('誘い出す相手は、止まっている敵か、こちらへ近づく敵だけ。離れていく敵しかいなければ、目標へ進む', () => {
    const leaving = guard({ x: 3, y: 8 }, { moving: true, heading: Math.PI / 2 });
    expect(lure({ units: [leaving] })?.aim).toBe('objective');
    expect(lure({ units: [] })?.aim).toBe('objective');
  });

  it('索敵時の誘引は、地点に着く前も、着いたあとも、目標が本陣の部隊にも効く。守勢の部隊には効かない', () => {
    expect(lure()?.aim).toBe('lure');
    expect(lure({ objectiveReached: true })?.aim).toBe('lure');
    expect(lure({ objective: 'base' })?.aim).toBe('lure');
    expect(lure({ operation: 'defense' })?.aim).not.toBe('lure');
  });
});
