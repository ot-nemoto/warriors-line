import { describe, expect, it } from 'vitest';
import {
  battlefieldViewFor,
  combatRulesOf,
  dist,
  makeConfig,
  resolveTraits,
  runBattle,
  Simulation,
  TRAIT_IDS,
  traitLevels,
  validateArmy,
  type BattleSetup,
  type Commander,
  type Operation,
  type TraitLevel,
  type TraitSetup,
  type OrderIntent,
  type UnitView,
} from '../src/core';
import { aimLabel, AIMS, chooseAim, PROTECT_RANGE, type AimCandidate, type AimId } from '../src/data/aims';
import { COMMANDERS, GENERAL_ID, traitInEffect, WAIT_PATIENCE } from '../src/data/commanders';
import { getPreset, mirrorArmy } from '../src/data/presets';
import { defaultPlan } from '../src/ui/state';
import { soloArmy } from './helpers';

const unitOf = (sim: Simulation, id: string) => sim.frames.at(-1)!.units.find((u) => u.id === id);
/** 全部隊に付ける武将 */
const general = COMMANDERS[GENERAL_ID];
const G = GENERAL_ID;
/** 前の型と同じ動きになる個性（読み替え） */
const WAIT: TraitSetup = { waiting: 'cue' };
const AVOID: TraitSetup = { stance: 'avoid' };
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

  it('待ちのある部隊は味方の接敵まで動かず、接敵のあとに動き出す', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'w', type: 'archer', pos: { x: 5, y: 1 }, commanderId: G, traits: WAIT },
        { id: 'c', type: 'spear', pos: { x: 5, y: 3 }, commanderId: G },
      ]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 8 }, reaction: 'hold' }]),
    };
    const r = runBattle(setup, makeConfig(), COMMANDERS);
    const contact = r.events.find((ev) => ev.kind === 'contact')!;
    expect(contact).toMatchObject({ a: 'P:c', b: 'E:e' });

    const position = (time: number) => r.frames.find((f) => Math.abs(f.time - time) < 1e-9)!.units.find((u) => u.id === 'P:w')!;
    for (const frame of r.frames.filter((f) => f.time <= contact.time + 1e-9)) {
      const w = frame.units.find((u) => u.id === 'P:w')!;
      expect(w.x).toBe(5);
      expect(w.y).toBe(1);
    }
    expect(position(contact.time + 1).y).toBeGreaterThan(1.5);

    const orders = r.events.filter((ev) => ev.kind === 'order' && ev.unit === 'P:w');
    expect(orders.map((ev) => ev.kind === 'order' && [ev.time, ev.intent.kind, ev.reaction])).toEqual([
      [0, 'hold', 'hold'],
      [contact.time, 'goal', 'pass'],
    ]);
  });

  it('待ちのある部隊は敵が3マスまで近づくと動き出す', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'w', type: 'archer', pos: { x: 5, y: 1 }, commanderId: G, traits: WAIT }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 8 }, path: [{ x: 5, y: 0 }] }]),
    };
    const r = runBattle(setup, makeConfig(), COMMANDERS);
    const moved = r.events.find((ev) => ev.kind === 'order' && ev.intent.kind === 'goal')!;
    const frame = r.frames.find((f) => Math.abs(f.time - moved.time) < 1e-9)!;
    const enemy = frame.units.find((u) => u.id === 'E:e')!;
    // 判断は 0.5 秒ごとなので、3 マスを切ってから 0.5 秒以内に動き出す
    expect(dist(enemy, { x: 5, y: 1 })).toBeLessThanOrEqual(3);
    expect(dist(enemy, { x: 5, y: 1 })).toBeGreaterThan(3 - makeConfig().speed * 0.5 - 1e-6);
  });

  it(`待ちのある部隊はきっかけがなくても、開戦から ${WAIT_PATIENCE} 秒で動き出す`, () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'w', type: 'archer', pos: { x: 5, y: 1 }, commanderId: G, traits: WAIT }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 9 }, reaction: 'hold' }]),
    };
    const r = runBattle(setup, makeConfig(), COMMANDERS);
    const orders = r.events.filter((ev) => ev.kind === 'order' && ev.unit === 'P:w');
    expect(orders.map((ev) => ev.kind === 'order' && [ev.time, ev.intent.kind])).toEqual([
      [0, 'hold'],
      [WAIT_PATIENCE, 'goal'],
    ]);
    const before = r.frames.find((f) => Math.abs(f.time - WAIT_PATIENCE) < 1e-9)!.units.find((u) => u.id === 'P:w')!;
    expect(before).toMatchObject({ x: 5, y: 1 });
  });

  it('全部隊に待ちのある軍どうしの対戦は、時間切れの前に戦いが始まる', () => {
    // 本陣の前の部隊（守勢）も含めて、全部隊を攻勢の待ちのある部隊にする
    const units = getPreset('standard').army.units.map((u) => ({ ...u, path: [], commanderId: G, traits: WAIT, operation: undefined }));
    const r = runBattle({ player: mirrorArmy({ units }), enemy: { units } }, makeConfig(), COMMANDERS);
    const contact = r.events.find((ev) => ev.kind === 'contact')!;
    expect(contact.time).toBeGreaterThan(WAIT_PATIENCE);
    expect(r.reason).not.toBe('timeout');
  });

  it('待ちのある部隊は一度動き出したら、きっかけが消えても待ちに戻らない', () => {
    const self: UnitView = {
      id: 'P:w', side: 'player', type: 'archer', pos: { x: 5, y: 1 }, heading: 0, strength: 1000, engaged: false, contacted: false,
    };
    const enemy: UnitView = { ...self, id: 'E:e', side: 'enemy', pos: { x: 5, y: 9 } };
    const context = { time: 10, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits(WAIT), sightRange: 20, goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } } };
    // 接敵した味方は撃破され、敵も 3 マスより遠い
    expect(general.decide(battlefieldViewFor(self, [self, enemy], context))?.aim).toBe('wait');
    // 待っている間（今の狙いが「時機を待つ」）は待ち続ける
    expect(general.decide(battlefieldViewFor(self, [self, enemy], { ...context, currentAim: 'wait', currentIntent: { kind: 'hold' } }))?.aim).toBe('wait');
    const moving = battlefieldViewFor(self, [self, enemy], { ...context, currentAim: 'raid', currentIntent: { kind: 'goal' } });
    expect(general.decide(moving)).toEqual({ aim: 'raid', intent: { kind: 'goal' }, path: [{ x: 5, y: 10 }], reaction: 'pass' });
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

  it('避ける部隊は敵の少ない側の端を進み、敵を避けて敵の本陣に到達する', () => {
    const setup: BattleSetup = {
      // 開戦から敵が見えるように、索敵範囲を一番広くする（wideSight）
      player: soloArmy([{ id: 'r', type: 'cavalry', pos: { x: 3, y: 2 }, commanderId: G, traits: { ...AVOID, sight: 'r5' } }]),
      // 左寄りに敵を並べる（避ける部隊は左の端のほうが近い）
      enemy: soloArmy([0.8, 2, 3.2].map((x, i) => ({ id: `e${i}`, type: 'spear' as const, pos: { x, y: 7 + (i % 2) }, reaction: 'hold' as const }))),
    };
    const r = runBattle(setup, wideSight(), COMMANDERS);
    expect(r).toMatchObject({ winner: 'player', reason: 'goal' });
    expect(r.events.some((ev) => ev.kind === 'contact')).toBe(false);
    const orders = r.events.filter((ev) => ev.kind === 'order');
    expect(orders.every((ev) => ev.kind === 'order' && ev.intent.kind === 'move' && ev.intent.point.x === 9.5)).toBe(true);
    // 敵の反応する距離（1.5 マス）に入らずに進む
    for (const frame of r.frames) {
      const runner = frame.units.find((u) => u.id === 'P:r')!;
      for (const enemy of frame.units.filter((u) => u.side === 'enemy')) expect(dist(runner, enemy)).toBeGreaterThan(1.5);
    }
  });

  it('避ける部隊は曲がり角を過ぎたら、追い越した敵につられて端を変えない', () => {
    // 敵の槍 3 部隊が、避ける部隊の背後で右の端へ寄っていく
    const setup: BattleSetup = {
      // 開戦から敵が見えるように、索敵範囲を一番広くする（wideSight）
      player: soloArmy([{ id: 'r', type: 'cavalry', pos: { x: 5, y: 2 }, commanderId: G, traits: { ...AVOID, sight: 'r5' } }]),
      enemy: soloArmy([0, 1, 2].map((i) => ({
        id: `e${i}`, type: 'spear' as const, pos: { x: 1 + i, y: 7 + (i % 2) * 0.9 },
        path: [{ x: 1 + i, y: 3 }, { x: 8.5 - i * 0.6, y: 3 }], reaction: 'hold' as const,
      }))),
    };
    const r = runBattle(setup, wideSight({ timeLimit: 60 }), COMMANDERS);
    expect(r).toMatchObject({ winner: 'player', reason: 'goal' });
    const lanes = r.events.flatMap((ev) => (ev.kind === 'order' && ev.intent.kind === 'move' ? [ev.intent.point.x] : []));
    expect(new Set(lanes)).toEqual(new Set([9.5]));
    // 端を行き来しなければ、最初と曲がり角で向きを変える間（約 2 秒）を含めて 17 秒以内に着く
    expect(r.time).toBeLessThan(17);
  });

  it('避ける部隊は敵が同じ数なら近い側の端を選ぶ', () => {
    const self: UnitView = {
      id: 'P:r', side: 'player', type: 'cavalry', pos: { x: 3, y: 2 }, heading: 0, strength: 1000, engaged: false, contacted: false,
    };
    const view = battlefieldViewFor(self, [self], {
      time: 0, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits(AVOID), sightRange: 20, goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } },
    });
    expect(general.decide(view)).toEqual({
      aim: 'raid', intent: { kind: 'move', point: { x: 0.5, y: 8.5 } }, path: [{ x: 0.5, y: 8.5 }, { x: 5, y: 10 }], reaction: 'retreat',
    });
  });

  it('待ちのある、避ける部隊は、待ち終えて動き出すとき、敵の少ない側の端を選ぶ（待っていた位置に近い端に決めない）', () => {
    const self: UnitView = {
      id: 'P:r', side: 'player', type: 'cavalry', pos: { x: 2, y: 2 }, heading: 0, strength: 1000, engaged: false, contacted: false,
    };
    // 左の端に近い敵（左の端の敵の数に数えるが、左の端への道はふさがない）
    const enemy: UnitView = { ...self, id: 'E:e', side: 'enemy', pos: { x: 3, y: 6 } };
    const view = (currentAim: string) => battlefieldViewFor(self, [self, enemy], {
      time: 31, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...AVOID, ...WAIT }), sightRange: 20,
      goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, currentIntent: { kind: 'hold' }, currentAim,
    });
    expect(general.decide(view('wait'))?.intent).toEqual({ kind: 'move', point: { x: 9.5, y: 8.5 } });
    // 端を進んでいて（狙いが「敵の本陣を目指す」）待っていたときは、今までどおり近い端を進んでいた端とみなす（#82）
    expect(general.decide(view('raid'))?.intent).toEqual({ kind: 'move', point: { x: 0.5, y: 8.5 } });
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

  describe('避ける部隊の個性「索敵」', () => {
    // 左の端（x = 0.5）を進む、避ける部隊
    const self: UnitView = {
      id: 'P:r', side: 'player', type: 'cavalry', pos: { x: 0.5, y: 4 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
    };
    const ranges = makeConfig().sightRange;
    const enemyAt = (id: string, x: number, y: number): UnitView => ({ ...self, id, side: 'enemy', pos: { x, y } });
    const decide = (
      sight: keyof typeof ranges | number, enemies: UnitView[], me: UnitView = self,
      currentIntent: OrderIntent = { kind: 'move', point: { x: 0.5, y: 8.5 } },
      caution: 'low' | 'normal' | 'high' = 'normal',
    ) => general.decide(battlefieldViewFor(me, [me, ...enemies], {
      time: 5, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits(typeof sight === 'number' ? { ...AVOID, caution } : { ...AVOID, sight, caution }),
      // sight は索敵の段階か、索敵範囲の広さ（マス。段階と関係のない道の選び方を確かめるときに使う）
      sightRange: typeof sight === 'number' ? sight : ranges[sight],
      // 端を進んでいる部隊の、今の狙いは「敵の本陣を目指す」
      goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, currentIntent, currentAim: 'raid',
    }));
    const goal = { x: 5, y: 10 };
    const left = { aim: 'raid', intent: { kind: 'move', point: { x: 0.5, y: 8.5 } }, path: [{ x: 0.5, y: 8.5 }, goal], reaction: 'retreat' };
    const right = { aim: 'raid', intent: { kind: 'move', point: { x: 9.5, y: 8.5 } }, path: [{ x: 9.5, y: 8.5 }, goal], reaction: 'retreat' };
    /** 高さ y で横切って右の端へ移る指示 */
    const crossAt = (y: number) => ({
      aim: 'raid', intent: { kind: 'move', point: { x: 9.5, y } }, path: [{ x: 9.5, y }, { x: 9.5, y: 8.5 }, goal], reaction: 'retreat',
    });
    const hold = { aim: 'raid', intent: { kind: 'hold' }, path: [], reaction: 'retreat' };

    it('段階が上がるほど、索敵範囲が広い。どの段階でも、反応する距離より広い', () => {
      const levels = traitLevels('sight');
      expect(ranges[levels[0]]).toBeGreaterThan(makeConfig().reactionRadius);
      for (let i = 1; i < levels.length; i++) expect(ranges[levels[i]]).toBeGreaterThan(ranges[levels[i - 1]]);
    });

    it('索敵範囲の外の敵では道を変えず、範囲の中に入ると、詰まりそうな道を避けて反対の端へ移る', () => {
      // 3.3 マス先の敵：範囲 3 の「1」には見えず、範囲 3.5 の「2」には見える
      expect(decide('r1', [enemyAt('E:b', 0.5, 7.3)])).toEqual(left);
      expect(decide('r2', [enemyAt('E:b', 0.5, 7.3)])).toEqual(crossAt(4));
    });

    it('道から離れた敵や、後ろの敵では、道を変えない', () => {
      expect(decide('r5', [enemyAt('E:side', 2.5, 6)])).toEqual(left);
      expect(decide('r5', [enemyAt('E:back', 0.5, 2)])).toEqual(left);
    });

    it('反対の端へは、斜めに戦場の真ん中を抜けず、横切って移る。横切る高さがふさがれていれば、下がってから横切る', () => {
      // 真ん中の敵（5, 6.5）は、右の端の曲がり角へ斜めに向かう線の上にいるが、高さ 4 で横切る道からは離れている
      expect(decide(5.5, [enemyAt('E:b', 0.5, 6.5), enemyAt('E:c', 5, 6.5)])).toEqual(crossAt(4));
      // 高さ 4 を横切る道の近くに敵がいれば、通れる高さまで下がってから横切る
      const order = decide(5.5, [enemyAt('E:b', 0.5, 6.5), enemyAt('E:c', 5, 4.5)]);
      const y = (order?.intent as { point: { y: number } }).point.y;
      expect(y).toBeLessThan(4);
      expect(order).toEqual(crossAt(y));
    });

    it('移っている途中は、横切る道を続け、途中で止まらない。横切り終えたら、端を進む', () => {
      const enemies = [enemyAt('E:b', 0.5, 6.5), enemyAt('E:c', 5, 6.5)];
      const midway: UnitView = { ...self, pos: { x: 5, y: 4 } };
      expect(decide(5.5, enemies, midway, crossAt(4).intent as OrderIntent)).toEqual(crossAt(4));
      // 移る先の端に敵が多くても（索敵範囲の外）、敵の数で端を変える決まりでは、元の端へ戻らない
      const crowded = [...enemies, enemyAt('E:r1', 7, 9.8), enemyAt('E:r2', 7.5, 9.9), enemyAt('E:r3', 8, 9.7)];
      expect(decide(5.5, crowded, midway, crossAt(4).intent as OrderIntent)).toEqual(crossAt(4));
      const arrived: UnitView = { ...self, pos: { x: 9.5, y: 4 } };
      expect(decide(5.5, enemies, arrived, crossAt(4).intent as OrderIntent)).toEqual(right);
    });

    it('移っている途中で横切る道が詰まりそうになったら、慎重さが低い部隊は押し通し、ほかはその場で待つ（元の端へは戻らない）', () => {
      const midway: UnitView = { ...self, pos: { x: 5, y: 4 } };
      // 右の端を進む道（x = 9.5）の近くに敵が入ってきた
      const enemies = [enemyAt('E:b', 0.5, 6.5), enemyAt('E:in', 9, 6)];
      const intent = crossAt(4).intent as OrderIntent;
      expect(decide(5.5, enemies, midway, intent, 'low')).toEqual(crossAt(4));
      // 待つときも、移る先の地点を覚えている
      const holdToward = { aim: 'raid', intent: { kind: 'hold', point: { x: 9.5, y: 4 } }, path: [], reaction: 'retreat' };
      expect(decide(5.5, enemies, midway, intent, 'normal')).toEqual(holdToward);
      expect(decide(5.5, enemies, midway, intent, 'high')).toEqual(holdToward);
      // 待ったあとの判断でも、元の端へ戻らずに待ち続け、通り道が空いたら移る先の端へ向かう
      for (const pos of [{ x: 5, y: 4 }, { x: 6, y: 4 }, { x: 4, y: 4 }]) {
        expect(decide(5.5, enemies, { ...self, pos }, holdToward.intent as OrderIntent, 'normal')).toEqual(holdToward);
      }
      expect(decide(5.5, [enemyAt('E:b', 0.5, 6.5)], { ...self, pos: { x: 6, y: 4 } }, holdToward.intent as OrderIntent, 'normal')).toEqual(crossAt(4));
    });

    it('判断の合間に横切る地点を通り過ぎても、移る先の端に着いていれば、横切り終えたとみなす', () => {
      const passed: UnitView = { ...self, pos: { x: 9.5, y: 4.6 } };
      expect(decide(5.5, [enemyAt('E:b', 0.5, 6.5)], passed, crossAt(4).intent as OrderIntent)).toEqual(right);
    });

    it('今の道も反対の端へ移る道も詰まりそうなら、その場で待ち、待っている間も待ち続ける', () => {
      const enemies = [enemyAt('E:b', 0.5, 6.5), enemyAt('E:w1', 2.5, 4), enemyAt('E:w2', 2.5, 1.5)];
      expect(decide(5.5, enemies)).toEqual(hold);
      expect(decide(5.5, enemies, self, { kind: 'hold' })).toEqual(hold);
      // ふさぐ敵が離れたら、同じ端を進む
      expect(decide(5.5, [enemyAt('E:off', 2.5, 7.5)], self, { kind: 'hold' })).toEqual(left);
    });

    it('曲がり角を過ぎたら、ほかに道がないので、索敵範囲が広くても待たずに本陣へ向かう', () => {
      const pastTurn: UnitView = { ...self, pos: { x: 0.5, y: 8.6 } };
      // どちらの敵も見えている。曲がり角の手前なら、すぐ後ろの敵 (1.2, 7.8) で端への道が詰まりそうとみなして待つが、
      // 曲がり角を過ぎたので、待たずに（hold を出さずに）端から本陣へ向かう
      const enemies = [enemyAt('E:b', 1.8, 9.6), enemyAt('E:c', 1.2, 7.8)];
      for (const sight of ['r1', 'r5'] as const) expect(decide(sight, enemies, pastTurn)).toEqual(left);
    });

    it('本陣の近くで突っ込むときは、索敵範囲が広くても待たない', () => {
      const near: UnitView = { ...self, pos: { x: 3.5, y: 8.5 } };
      const order = decide('r5', [enemyAt('E:b', 4.2, 9.2)], near);
      expect(order?.reaction).toBe('advance');
      expect(order?.intent.kind).toBe('move');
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

  it('守勢の部隊は、本陣から離れていれば本陣の近くへ戻る', () => {
    const r = runBattle({
      player: soloArmy([{ id: 'g', type: 'spear', pos: { x: 8, y: 3 }, commanderId: G, operation: DEFENSE }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 1, y: 9 }, reaction: 'hold' }]),
    }, makeConfig({ timeLimit: 10 }), COMMANDERS);
    const last = r.frames.at(-1)!.units.find((u) => u.id === 'P:g')!;
    expect(dist(last, { x: 5, y: 0 })).toBeCloseTo(2, 1);
    expect(r.events.filter((ev) => ev.kind === 'order').map((ev) => ev.kind === 'order' && ev.intent.kind)).toEqual(['move', 'hold']);
  });

  it('守勢の部隊は、丸めた戻り先に着いたら待つ', () => {
    for (const pos of [{ x: 6.7, y: 2.7 }, { x: 9, y: 1 }, { x: 2.1, y: 2.4 }, { x: 7.9, y: 2.3 }]) {
      const r = runBattle({
        player: soloArmy([{ id: 'g', type: 'spear', pos, commanderId: G, operation: DEFENSE }]),
        enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 1, y: 9 }, reaction: 'hold' }]),
      }, makeConfig({ timeLimit: 15 }), COMMANDERS);
      expect(r.events.filter((ev) => ev.kind === 'order').map((ev) => ev.kind === 'order' && ev.intent.kind)).toEqual(['move', 'hold']);
    }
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
      { id: 'b', type: 'spear', pos: { x: 4, y: 1 }, traits: { caution: 'extreme' } as never },
      { id: 'c', type: 'spear', pos: { x: 6, y: 1 }, traits: { caution: 'high' } },
    ]);
    expect(validateArmy(army, 'player', makeConfig(), COMMANDERS)).toEqual([
      '存在しない個性: a (bravery)',
      '存在しない個性の段階: b (caution: extreme)',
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
    expect(resolveTraits(Object.create({ caution: 'bad' }))).toEqual({ caution: 'normal', sight: 'r2', matchup: 'none', support: 'none', protect: 'normal', stance: 'push', waiting: 'none' });
    const traits = resolveTraits({ caution: 'low' });
    expect(Object.isFrozen(traits)).toBe(true);
    expect(() => { (traits as { caution: string }).caution = 'high'; }).toThrow(TypeError);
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
        { id: 'careful', type: 'spear', pos: { x: 3, y: 1 }, commanderId: 'spy', traits: { caution: 'high' } },
        { id: 'plain', type: 'spear', pos: { x: 6, y: 1 }, commanderId: 'spy' },
      ]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 9 }, commanderId: 'spy', traits: { caution: 'low' } }]),
    };
    runBattle(setup, makeConfig({ timeLimit: 0.1 }), { spy });
    expect(seen.get('P:careful')).toEqual({ caution: 'high', sight: 'r2', matchup: 'none', support: 'none', protect: 'normal', stance: 'push', waiting: 'none' });
    expect(seen.get('P:plain')).toEqual({ caution: 'normal', sight: 'r2', matchup: 'none', support: 'none', protect: 'normal', stance: 'push', waiting: 'none' });
    expect(seen.get('E:e')).toEqual({ caution: 'low', sight: 'r2', matchup: 'none', support: 'none', protect: 'normal', stance: 'push', waiting: 'none' });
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
      unit.traits = i < 7 ? {} : WAIT;
    });
    const setup: BattleSetup = { player, enemy: getPreset('dango').army };
    for (const mode of ['all', 'single'] as const) {
      const a = runBattle(setup, makeConfig({ damageMode: mode }), COMMANDERS);
      const b = runBattle(structuredClone(setup), makeConfig({ damageMode: mode }), COMMANDERS);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(a.events.some((ev) => ev.kind === 'order')).toBe(true);
    }
  });
});

describe('個性が効くかどうか（traitInEffect）', () => {
  // 全部隊に同じ個性の組み合わせ（base）を付け、1 つの個性の段階だけを変えて、2 つの盤面で戦わせる。
  // - 初期配置 対 団子型
  // - 標準型を上下反転した配置 対 分散型（「迎撃」（前の版の「守り」）は、初期配置ではどの敵とも動きが変わらなかったため。#93）
  // 効く個性は、どちらかの盤面で動きが変わり、効かない個性は、どちらの盤面でも変わらないことを確かめる（時間がかかるので盤面は増やさない）
  const boards = [
    { player: () => defaultPlan().army, enemy: 'dango' },
    { player: () => mirrorArmy(getPreset('standard').army), enemy: 'spread' },
  ] as const;
  // 守勢の部隊は、迎撃を「慎重」にする。迎撃を自分から測るので（#135）、既定の「標準」では、見えた敵（索敵 近距離 3.5 マス）の
  // ほとんどに先に迎え撃ちに出て、援護などのほかの狙いを選ぶ場面が、この盤面ではなくなるため
  const bases: [string, TraitSetup, Operation][] = [['個性なし', {}, 'offense'], ['待ちあり', WAIT, 'offense'], ['避ける', AVOID, 'offense'], ['守勢', { protect: 'near' }, DEFENSE]];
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
    expect(chooseAim([orderFor('matchup', 40), orderFor('raid', 60)], ['matchup', 'raid'])?.aim).toBe('raid');
    expect(chooseAim([orderFor('raid', 60), orderFor('matchup', 40)], ['matchup', 'raid'])).toEqual({
      aim: 'raid', intent: { kind: 'hold' }, path: [], reaction: 'hold',
    });
  });

  it('同じ点数なら、候補の並びではなく、優先順で前にある狙いを選ぶ', () => {
    const tied = [orderFor('raid', 50), orderFor('matchup', 50)];
    expect(chooseAim(tied, ['matchup', 'raid'])?.aim).toBe('matchup');
    expect(chooseAim(tied, ['raid', 'matchup'])?.aim).toBe('raid');
  });

  it('今は選べない狙い（undefined）、優先順にない狙い、点数が数でない狙いは選ばない。選べる狙いがなければ指示を返さない', () => {
    expect(chooseAim([undefined, orderFor('raid', 10)], ['matchup', 'raid'])?.aim).toBe('raid');
    expect(chooseAim([orderFor('defend', 100), orderFor('raid', 10)], ['matchup', 'raid'])?.aim).toBe('raid');
    expect(chooseAim([orderFor('matchup', NaN), orderFor('raid', 10)], ['matchup', 'raid'])?.aim).toBe('raid');
    expect(chooseAim([undefined], ['matchup'])).toBeUndefined();
    expect(chooseAim([], ['matchup'])).toBeUndefined();
  });

  it('武将は狙いの候補を宣言し、対戦で出す指示の狙いは宣言した候補のどれか', () => {
    expect(general.aims?.length).toBeGreaterThan(0);
    for (const aim of general.aims ?? []) expect(Object.keys(AIMS)).toContain(aim);
    const used = new Map<string, Set<string>>();
    for (const [name, traits, operation] of [['個性なし', {}, 'offense'], ['待ちあり', WAIT, 'offense'], ['避ける', AVOID, 'offense'], ['守勢', {}, DEFENSE]] as const) {
      const units = defaultPlan().army.units.map((unit) => ({ ...unit, traits, operation }));
      const r = runBattle({ player: { units }, enemy: getPreset('standard').army }, makeConfig(), COMMANDERS);
      const aims = r.events.flatMap((ev) => (ev.kind === 'order' && ev.unit.startsWith('P:') ? [ev.aim] : []));
      expect(aims.length).toBeGreaterThan(0);
      used.set(name, new Set(aims.map(String)));
      for (const aim of aims) expect(general.aims).toContain(aim);
    }
    expect(used.get('個性なし')).toEqual(new Set(['raid']));
    expect(used.get('待ちあり')).toEqual(new Set(['wait', 'raid']));
    expect(used.get('避ける')).toEqual(new Set(['raid']));
    expect(used.get('守勢')).toEqual(new Set(['post', 'defend']));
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

describe('個性「相性」', () => {
  // 自軍の本陣の近くにいる槍隊（槍は騎馬に有利、弓に不利）
  const self: UnitView = {
    id: 'P:s', side: 'player', type: 'spear', pos: { x: 5, y: 1 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const enemyAt = (id: string, type: UnitView['type'], y: number): UnitView => ({ ...self, id, side: 'enemy', type, pos: { x: 5, y } });
  const viewFor = (matchupLevel: 'none' | 'm1' | 'm2' | 'm3', enemies: UnitView[], time = 40, base: TraitSetup = {}, operation?: Operation) => battlefieldViewFor(self, [self, ...enemies], {
    time, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...base, matchup: matchupLevel }), operation, sightRange: 20,
    goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, currentIntent: { kind: 'attack', target: enemies[0].id },
  });
  const choice = (level: 'none' | 'm1' | 'm2' | 'm3', enemies: UnitView[]) => {
    const order = general.decide(viewFor(level, enemies));
    return [order?.aim, order?.intent.kind === 'attack' && order.intent.target];
  };

  it('有利な敵が少し遠いとき、段階が上がると、一番近い同じ相性の敵より有利な敵へ向かう', () => {
    // 同じ相性の槍隊が 2 マス、有利な騎馬隊が 4 マス
    const enemies = [enemyAt('E:same', 'spear', 3), enemyAt('E:good', 'cavalry', 5)];
    expect(choice('none', enemies)).toEqual(['raid', false]);
    expect(choice('m1', enemies)).toEqual(['raid', false]);
    expect(choice('m2', enemies)).toEqual(['matchup', 'E:good']);
    expect(choice('m3', enemies)).toEqual(['matchup', 'E:good']);
  });

  it('一番近く見える敵が有利でなければ、相性では向かわず、敵の本陣へ向かう', () => {
    // 不利な弓隊が 2 マス、同じ相性の槍隊が 4 マス
    const enemies = [enemyAt('E:bad', 'archer', 3), enemyAt('E:same', 'spear', 5)];
    for (const level of ['none', 'm1', 'm2', 'm3'] as const) expect(choice(level, enemies)).toEqual(['raid', false]);
  });

  it('段階が高いほど、遠くの有利な敵まで選ぶ', () => {
    // 同じ相性の槍隊が 2 マス、有利な騎馬隊が 6 マス（見かけの距離: 1 で 4.5、2 で 3、3 で 1.5）
    const enemies = [enemyAt('E:same', 'spear', 3), enemyAt('E:good', 'cavalry', 7)];
    expect(choice('m2', enemies)).toEqual(['raid', false]);
    expect(choice('m3', enemies)).toEqual(['matchup', 'E:good']);
  });

  it('一番近い敵が有利なら、その敵へ「相性の良い敵を攻める」として向かう（「なし」では敵の本陣へ向かう）', () => {
    const enemies = [enemyAt('E:good', 'cavalry', 3), enemyAt('E:same', 'spear', 5)];
    expect(choice('none', enemies)).toEqual(['raid', false]);
    expect(choice('m1', enemies)).toEqual(['matchup', 'E:good']);
  });

  it('待ちのある部隊は、相性があっても、きっかけが起きるまでは待つ', () => {
    const enemies = [enemyAt('E:good', 'cavalry', 8)];
    const waiting = viewFor('m3', enemies, 0, WAIT);
    expect(general.decide({ ...waiting, currentIntent: undefined })?.aim).toBe('wait');
    expect(general.decide(viewFor('m3', enemies, 40, WAIT))?.aim).toBe('matchup');
  });

  it('避ける部隊にも、守勢の部隊にも効く（型で縛らない）', () => {
    const enemies = [enemyAt('E:good', 'cavalry', 3.5)];
    // 守勢の部隊は、迎撃を「慎重」にして、自分から 2.5 マスの敵を迎え撃たない場面で確かめる
    for (const [base, operation] of [[AVOID, 'offense'], [{ protect: 'near' }, DEFENSE]] as const) {
      expect(general.decide(viewFor('none', enemies, 40, base, operation))?.aim).not.toBe('matchup');
      expect(general.decide(viewFor('m1', enemies, 40, base, operation))?.aim).toBe('matchup');
    }
  });
});

describe('個性「援護」（#138）：味方の戦いを、倒れるまでの時間で見積もる', () => {
  // 自軍の本陣の近くにいる、交戦していない騎馬隊（前＝y が増える向きを向いている）
  const self: UnitView = {
    id: 'P:s', side: 'player', type: 'cavalry', pos: { x: 5, y: 1 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: true,
  };
  const ally = (id: string, x: number, y: number, strength = 1000, type: UnitView['type'] = 'spear', extra: Partial<UnitView> = {}): UnitView =>
    ({ ...self, id, pos: { x, y }, strength, type, engaged: true, ...extra });
  const enemy = (id: string, x: number, y: number, strength = 1000, type: UnitView['type'] = 'archer'): UnitView =>
    ({ ...self, id, side: 'enemy', pos: { x, y }, strength, type, engaged: true });
  type Level = TraitLevel<'support'>;
  const decide = (level: Level, units: UnitView[], me: UnitView = self, base: TraitSetup = {}, operation?: Operation) => general.decide(battlefieldViewFor(me, [me, ...units], {
    time: 40, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...base, support: level }), operation, sightRange: 20,
    goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } },
  }));
  const choice = (...args: Parameters<typeof decide>) => {
    const order = decide(...args);
    return order?.aim === 'support' && order.intent.kind === 'attack' ? order.intent.target : order?.aim;
  };
  // 味方の槍（残兵 1000）が、自分から 3 マス先で、槍に強い弓（残兵 1000）と戦っている。
  // 味方は毎秒 150 受けて 6.7 秒で倒れ、弓は毎秒 67 しか受けないので倒しきるまで 15 秒（このままでは抜かれる）
  const losing = [ally('P:a', 5, 3), enemy('E:a', 5, 4)];

  it('救援：味方が先に倒れる見積もりで、自分が間に合い、加われば先に倒しきれるときだけ助けに行く', () => {
    expect(choice('none', losing)).not.toBe('E:a');
    // 騎馬（弓に強い）は 2.5 秒で着き、弓を 6.3 秒で倒しきれる（味方が倒れる 6.7 秒より先）
    expect(choice('rescue', losing)).toBe('E:a');
    expect(choice('reinforce', losing)).toBe('E:a');
    // 槍（弓に弱い）が加わっても、弓を倒しきるのは 8.8 秒で、味方が先に倒れるので行かない
    expect(choice('rescue', losing, { ...self, type: 'spear' })).not.toBe('E:a');
    // 同じ戦いでも、6 マス先（着くまで 7.5 秒）なら間に合わないので行かない
    expect(choice('rescue', [ally('P:a', 5, 6), enemy('E:a', 5, 7)])).not.toBe('E:a');
  });

  it('加勢：抜かれそうにない味方には、救援では行かず、加勢なら戦いが終わる前に着けるときだけ加わる', () => {
    // 味方の槍が、槍に弱い騎馬と戦っている（味方が倒れるまで 15 秒、騎馬を倒しきるまで 6.7 秒）
    const winning = [ally('P:w', 5, 3), enemy('E:w', 5, 4, 1000, 'cavalry')];
    expect(choice('rescue', winning)).not.toBe('E:w');
    expect(choice('reinforce', winning)).toBe('E:w');
    // 7 マス先（着くまで 8.75 秒）では、戦いが終わる 6.7 秒に間に合わないので加わらない
    expect(choice('reinforce', [ally('P:w', 5, 8), enemy('E:w', 5, 9, 1000, 'cavalry')])).not.toBe('E:w');
    // 救援が要る味方がいれば、近くで加勢できる味方より先に助ける（並び順によらない）
    const close = [ally('P:w', 6, 1.5), enemy('E:w', 6, 2.5, 1000, 'cavalry')];
    expect(choice('reinforce', [...close, ...losing])).toBe('E:a');
    expect(choice('reinforce', [...losing, ...close])).toBe('E:a');
  });

  it('救援が要る味方が何部隊もいれば、守勢の味方を先に、それ以外は倒れるまでが短い味方を先に助ける', () => {
    // 左の味方（残兵 800、5.3 秒で倒れる）と右の味方（残兵 1000、6.7 秒で倒れる）が、どちらも弓（残兵 600）と戦っている
    const left = [ally('P:l', 3, 2, 800), enemy('E:l', 3, 3, 600)];
    const right = (operation?: Operation) => [ally('P:r', 7, 2, 1000, 'spear', { operation }), enemy('E:r', 7, 3, 600)];
    expect(choice('rescue', [...left, ...right()])).toBe('E:l');
    expect(choice('rescue', [...right(), ...left])).toBe('E:l');
    expect(choice('rescue', [...left, ...right(DEFENSE)])).toBe('E:r');
    expect(choice('rescue', [...right(DEFENSE), ...left])).toBe('E:r');
  });

  it('向かう敵は、味方に一番ダメージを与えている敵', () => {
    // 味方の槍（残兵 800）が、騎馬（槍に与えるのは毎秒 67）と弓（毎秒 150）の 2 部隊に挟まれている。どちらも自分から同じ距離
    const units = [ally('P:a', 5, 3, 800), enemy('E:c', 4.2, 3.6, 300, 'cavalry'), enemy('E:a', 5.8, 3.6, 300)];
    expect(choice('rescue', units)).toBe('E:a');
    expect(choice('rescue', [units[0], units[2], units[1]])).toBe('E:a');
  });

  it('ダメージの与え方が「一人だけ」なら、味方に接していても、別の味方を攻撃している敵には向かわない（#139 のレビュー）', () => {
    // 弓 E:x は味方の槍 P:a にも接しているが、より近い味方の騎馬 P:b を攻撃しているとみなす。P:a を攻撃しているのは騎馬 E:c だけ
    const me = { ...self, type: 'spear' as const, pos: { x: 5, y: 1.5 } };
    const units = [ally('P:a', 5, 3), ally('P:b', 6.5, 4, 1000, 'cavalry'), enemy('E:c', 5, 3.9, 1000, 'cavalry'), enemy('E:x', 5.8, 3.6)];
    const order = general.decide(battlefieldViewFor(me, [me, ...units], {
      time: 40, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ support: 'reinforce' }), sightRange: 20,
      goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, combat: combatRulesOf(makeConfig({ damageMode: 'single' })),
    }));
    expect(order?.aim === 'support' && order.intent.kind === 'attack' && order.intent.target).not.toBe('E:x');
  });

  it('自分が交戦中なら、救援が要る味方がいても助けに行かない', () => {
    expect(choice('reinforce', losing, { ...self, engaged: true })).not.toBe('E:a');
  });

  it('援護は相性より先に考える。待ちのある部隊も、動き出したあとは援護する', () => {
    // 自分（騎馬）に有利な、交戦していない弓が、味方の相手の弓より近くにいても、救援を先にする
    const free = { ...enemy('E:free', 7, 1), engaged: false };
    expect(choice('none', [free, ...losing], self, { matchup: 'm3' })).toBe('matchup');
    expect(choice('rescue', [free, ...losing], self, { matchup: 'm3' })).toBe('E:a');
    expect(choice('rescue', [free, ...losing], self, { matchup: 'm3', ...WAIT })).toBe('E:a');
  });

  it('避ける部隊にも、守勢の部隊にも効く（型で縛らない）', () => {
    // 守勢の部隊は、迎撃を「慎重」（2 マス）にして、3 マス先の弓を迎え撃たない場面で確かめる
    for (const [base, operation] of [[AVOID, 'offense'], [{ protect: 'near' }, DEFENSE]] as const) expect(choice('rescue', losing, self, base, operation)).toBe('E:a');
  });
});

describe('作戦「守勢」と個性「迎撃」（#126・#133）', () => {
  // 自軍の本陣（5, 0）から 2 マスの持ち場で待つ槍隊
  const self: UnitView = {
    id: 'P:s', side: 'player', type: 'spear', pos: { x: 5, y: 2 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const enemy = (id: string, x: number, y: number): UnitView => ({ ...self, id, side: 'enemy', pos: { x, y } });
  type Level = TraitLevel<'protect'>;
  const decide = (level: Level, enemies: UnitView[], opts: { base?: TraitSetup; operation?: Operation; me?: UnitView; time?: number; sightRange?: number } = {}) => {
    const me = opts.me ?? self;
    return general.decide(battlefieldViewFor(me, [me, ...enemies], {
      time: opts.time ?? 40, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...opts.base, protect: level }),
      operation: opts.operation ?? DEFENSE, sightRange: opts.sightRange ?? 20,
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

  it('持ち場で待つ間は、見えている敵のうち自分に一番近い敵を向く相手にする。見えている敵がいなければ、向く相手はない（#135）', () => {
    // 4.5 マスの敵（積極でも迎え撃たない）と、7 マスの敵
    expect(decide('early', [at7, at45])).toMatchObject({ aim: 'post', intent: { kind: 'hold', face: 'E:45' } });
    // 索敵範囲（4 マス）の外の敵には向かない
    expect(decide('early', [at45], { sightRange: 4 })?.intent).toEqual({ kind: 'hold' });
    // 持ち場へ戻る間は、向く相手を決めない（移動の向きのまま戻る）
    expect(decide('normal', [at45], { me: { ...self, pos: { x: 5, y: 4 } } })?.intent).toEqual({ kind: 'move', point: { x: 5, y: 2 } });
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

  it('迎え撃つ敵がいなければ、持ち場で待つ（離れていれば持ち場へ戻る）', () => {
    expect(decide('normal', [])).toMatchObject({ aim: 'post', intent: { kind: 'hold' } });
    expect(decide('normal', [], { me: { ...self, pos: { x: 5, y: 4 } } })).toMatchObject({ aim: 'post', intent: { kind: 'move', point: { x: 5, y: 2 } } });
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

  it('迎え撃ちは、「時機を待つ」・援護・相性より先に選ぶ（同じ点数で、優先順が先頭）', () => {
    // 待ちのある守勢の部隊：きっかけがなく、まだ待つ場面
    expect(decide('normal', [at7], { base: WAIT, time: 0 })?.aim).toBe('wait');
    expect(choice('normal', [at25, at7], { base: WAIT, time: 0 })).toEqual(['defend', 'E:25']);
    // 槍に有利な騎馬が近く（自分から 3.5 マス、標準の 3 マスの外）にいても、迎撃の距離に入った敵を先に迎え撃つ
    const cavalry: UnitView = { ...enemy('E:c', 5, 5.5), type: 'cavalry' };
    expect(choice('normal', [cavalry], { base: { matchup: 'm3' } })).toEqual(['matchup', 'E:c']);
    expect(choice('normal', [cavalry, at25], { base: { matchup: 'm3' } })).toEqual(['defend', 'E:25']);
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

  it('相性：有利な敵が索敵範囲の外なら狙わず、範囲の中なら狙う', () => {
    // 槍に有利な騎馬が 3.77 マス先（2 の 3.5 マスには見えず、3 の 4 マスには見える）
    const cavalry = unit('E:c', 'enemy', 'cavalry', 7, 6.2);
    expect(general.decide(view([cavalry], { matchup: 'm3', sight: 'r2' }))?.aim).toBe('raid');
    expect(general.decide(view([cavalry], { matchup: 'm3', sight: 'r3' }))).toMatchObject({ aim: 'matchup', intent: { kind: 'attack', target: 'E:c' } });
  });

  it('援護：救援が要る味方の相手の敵が見えていなければ助けに行かず、見えていれば助けに行く', () => {
    // 味方の槍は 2.9 マス先で、槍に強い弓と戦っている（味方の様子は分かるが、3.8 マス先の弓は近距離の 3.5 マスでは見えない）
    const rider = { ...self, type: 'cavalry' as const };
    const ally = unit('P:ally', 'player', 'spear', 5, 5.9, { engaged: true, contacted: true });
    const archer = unit('E:a', 'enemy', 'archer', 5, 6.8, { engaged: true, contacted: true, strength: 700 });
    expect(general.decide(view([ally, archer], { support: 'rescue', sight: 'r2' }, rider))?.aim).toBe('raid');
    expect(general.decide(view([ally, archer], { support: 'rescue', sight: 'r3' }, rider))).toMatchObject({ aim: 'support', intent: { kind: 'attack', target: 'E:a' } });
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
