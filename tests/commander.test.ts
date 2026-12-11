import { describe, expect, it } from 'vitest';
import {
  battlefieldViewFor,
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
const POST: TraitSetup = { post: 'base' };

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
    const units = getPreset('standard').army.units.map((u) => ({ ...u, path: [], commanderId: G, traits: WAIT }));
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
      // 開戦から敵が見えるように、索敵範囲を一番広くする
      player: soloArmy([{ id: 'r', type: 'cavalry', pos: { x: 3, y: 2 }, commanderId: G, traits: { ...AVOID, sight: 'r5' } }]),
      // 左寄りに敵を並べる（避ける部隊は左の端のほうが近い）
      enemy: soloArmy([0.8, 2, 3.2].map((x, i) => ({ id: `e${i}`, type: 'spear' as const, pos: { x, y: 7 + (i % 2) }, reaction: 'hold' as const }))),
    };
    const r = runBattle(setup, makeConfig(), COMMANDERS);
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
      // 開戦から敵が見えるように、索敵範囲を一番広くする
      player: soloArmy([{ id: 'r', type: 'cavalry', pos: { x: 5, y: 2 }, commanderId: G, traits: { ...AVOID, sight: 'r5' } }]),
      enemy: soloArmy([0, 1, 2].map((i) => ({
        id: `e${i}`, type: 'spear' as const, pos: { x: 1 + i, y: 7 + (i % 2) * 0.9 },
        path: [{ x: 1 + i, y: 3 }, { x: 8.5 - i * 0.6, y: 3 }], reaction: 'hold' as const,
      }))),
    };
    const r = runBattle(setup, makeConfig({ timeLimit: 60 }), COMMANDERS);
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
    const decide = (sight: keyof typeof ranges, enemies: UnitView[], me: UnitView = self, current?: { intent: OrderIntent; aim: string }) =>
      general.decide(battlefieldViewFor(me, [me, ...enemies], {
        time: 5, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ sight }), sightRange: ranges[sight],
        goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, currentIntent: current?.intent, currentAim: current?.aim,
      }));
    const direct = { aim: 'raid', intent: { kind: 'goal' }, path: [{ x: 5, y: 10 }], reaction: 'pass' };
    const via = (x: number, y: number) => ({ aim: 'raid', intent: { kind: 'move', point: { x, y } }, path: [{ x, y }, { x: 5, y: 10 }], reaction: 'pass' });
    // 道の右寄りに、4.66 マス先の敵（範囲 4 の「2」には見えず、範囲 5.5 の「3」には見える）
    const blocker = enemyAt('E:b', 6.2, 6.5);

    it('索敵範囲の中に道をふさぐ敵がいれば、横にずらした経由点から本陣へ向かう。範囲の外なら、まっすぐ向かう', () => {
      expect(decide('r2', [blocker])).toEqual(direct);
      expect(decide('r3', [blocker])).toEqual(via(4.5, 6.5));
      expect(decide('r5', [blocker])).toEqual(via(4.5, 6.5));
    });

    it('まっすぐの道より大きく遠回りしないと避けられない敵なら、まっすぐ押し通す', () => {
      expect(decide('r5', [enemyAt('E:b', 5, 6)])).toEqual(direct);
    });

    it('選んだ経由点は、ふさがれない限り、通り過ぎるまで変えない。通り過ぎたら、経由点へ戻らない', () => {
      // 今選び直すなら (4.5, 6.5) が一番短いが、前に選んだ (3.5, 6.5) がふさがれていないので、そのまま進む
      const before = { intent: via(3.5, 6.5).intent as OrderIntent, aim: 'raid' };
      expect(decide('r5', [blocker])).toEqual(via(4.5, 6.5));
      expect(decide('r5', [blocker], self, before)).toEqual(via(3.5, 6.5));
      // 経由点 (4.5, 6.5) の高さを過ぎた位置で、まっすぐの道はまだ左前の敵にふさがれている。
      // 経由点を通る道はふさがれていないが、通り過ぎたので戻らない（ここでは、ほかに空いた道がないので、まっすぐ押し通す）
      const passed: UnitView = { ...self, pos: { x: 3, y: 7 } };
      const current = { intent: via(4.5, 6.5).intent as OrderIntent, aim: 'raid' };
      expect(decide('r5', [enemyAt('E:l', 2.6, 8.6)], passed, current)).toEqual(direct);
    });

    it('まっすぐの道が空いたら、選んでいた経由点があっても、まっすぐ向かう', () => {
      const current = { intent: via(4.5, 6.5).intent as OrderIntent, aim: 'raid' };
      expect(decide('r5', [], self, current)).toEqual(direct);
    });

    it('敵の本陣の周りの敵（どこから入っても避けられない敵）は、道をふさぐ敵に数えない', () => {
      for (const guard of [enemyAt('E:g', 5, 9), enemyAt('E:g', 4, 9.5)]) {
        expect(decide('r5', [guard])).toEqual(direct);
        expect(decide('r5', [blocker, guard])).toEqual(via(4.5, 6.5));
      }
    });

    it('一番手前のふさぐ敵の高さで回り道が見つからなければ、その先のふさぐ敵の高さで探す', () => {
      // すぐ横（道から 1.4 マス）の敵の高さでは、横へずれると大きく遠回りになる
      expect(decide('r3', [blocker, enemyAt('E:s', 6.4, 2.04)])).toEqual(via(4.5, 6.5));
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
      sight: keyof typeof ranges, enemies: UnitView[], me: UnitView = self,
      currentIntent: OrderIntent = { kind: 'move', point: { x: 0.5, y: 8.5 } },
      caution: 'low' | 'normal' | 'high' = 'normal',
    ) => general.decide(battlefieldViewFor(me, [me, ...enemies], {
      time: 5, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...AVOID, sight, caution }), sightRange: ranges[sight],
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
      // 3 マス先の敵：範囲 2.5 の「1」には見えず、範囲 4 の「2」には見える
      expect(decide('r1', [enemyAt('E:b', 0.5, 7)])).toEqual(left);
      expect(decide('r2', [enemyAt('E:b', 0.5, 7)])).toEqual(crossAt(4));
    });

    it('道から離れた敵や、後ろの敵では、道を変えない', () => {
      expect(decide('r5', [enemyAt('E:side', 2.5, 6)])).toEqual(left);
      expect(decide('r5', [enemyAt('E:back', 0.5, 2)])).toEqual(left);
    });

    it('反対の端へは、斜めに戦場の真ん中を抜けず、横切って移る。横切る高さがふさがれていれば、下がってから横切る', () => {
      // 真ん中の敵（5, 6.5）は、右の端の曲がり角へ斜めに向かう線の上にいるが、高さ 4 で横切る道からは離れている
      expect(decide('r3', [enemyAt('E:b', 0.5, 6.5), enemyAt('E:c', 5, 6.5)])).toEqual(crossAt(4));
      // 高さ 4 を横切る道の近くに敵がいれば、通れる高さまで下がってから横切る
      const order = decide('r3', [enemyAt('E:b', 0.5, 6.5), enemyAt('E:c', 5, 4.5)]);
      const y = (order?.intent as { point: { y: number } }).point.y;
      expect(y).toBeLessThan(4);
      expect(order).toEqual(crossAt(y));
    });

    it('移っている途中は、横切る道を続け、途中で止まらない。横切り終えたら、端を進む', () => {
      const enemies = [enemyAt('E:b', 0.5, 6.5), enemyAt('E:c', 5, 6.5)];
      const midway: UnitView = { ...self, pos: { x: 5, y: 4 } };
      expect(decide('r3', enemies, midway, crossAt(4).intent as OrderIntent)).toEqual(crossAt(4));
      // 移る先の端に敵が多くても（索敵範囲の外）、敵の数で端を変える決まりでは、元の端へ戻らない
      const crowded = [...enemies, enemyAt('E:r1', 7, 9.8), enemyAt('E:r2', 7.5, 9.9), enemyAt('E:r3', 8, 9.7)];
      expect(decide('r3', crowded, midway, crossAt(4).intent as OrderIntent)).toEqual(crossAt(4));
      const arrived: UnitView = { ...self, pos: { x: 9.5, y: 4 } };
      expect(decide('r3', enemies, arrived, crossAt(4).intent as OrderIntent)).toEqual(right);
    });

    it('移っている途中で横切る道が詰まりそうになったら、慎重さが低い部隊は押し通し、ほかはその場で待つ（元の端へは戻らない）', () => {
      const midway: UnitView = { ...self, pos: { x: 5, y: 4 } };
      // 右の端を進む道（x = 9.5）の近くに敵が入ってきた
      const enemies = [enemyAt('E:b', 0.5, 6.5), enemyAt('E:in', 9, 6)];
      const intent = crossAt(4).intent as OrderIntent;
      expect(decide('r3', enemies, midway, intent, 'low')).toEqual(crossAt(4));
      // 待つときも、移る先の地点を覚えている
      const holdToward = { aim: 'raid', intent: { kind: 'hold', point: { x: 9.5, y: 4 } }, path: [], reaction: 'retreat' };
      expect(decide('r3', enemies, midway, intent, 'normal')).toEqual(holdToward);
      expect(decide('r3', enemies, midway, intent, 'high')).toEqual(holdToward);
      // 待ったあとの判断でも、元の端へ戻らずに待ち続け、通り道が空いたら移る先の端へ向かう
      for (const pos of [{ x: 5, y: 4 }, { x: 6, y: 4 }, { x: 4, y: 4 }]) {
        expect(decide('r3', enemies, { ...self, pos }, holdToward.intent as OrderIntent, 'normal')).toEqual(holdToward);
      }
      expect(decide('r3', [enemyAt('E:b', 0.5, 6.5)], { ...self, pos: { x: 6, y: 4 } }, holdToward.intent as OrderIntent, 'normal')).toEqual(crossAt(4));
    });

    it('判断の合間に横切る地点を通り過ぎても、移る先の端に着いていれば、横切り終えたとみなす', () => {
      const passed: UnitView = { ...self, pos: { x: 9.5, y: 4.6 } };
      expect(decide('r3', [enemyAt('E:b', 0.5, 6.5)], passed, crossAt(4).intent as OrderIntent)).toEqual(right);
    });

    it('今の道も反対の端へ移る道も詰まりそうなら、その場で待ち、待っている間も待ち続ける', () => {
      const enemies = [enemyAt('E:b', 0.5, 6.5), enemyAt('E:w1', 2.5, 4), enemyAt('E:w2', 2.5, 1.5)];
      expect(decide('r3', enemies)).toEqual(hold);
      expect(decide('r3', enemies, self, { kind: 'hold' })).toEqual(hold);
      // ふさぐ敵が離れたら、同じ端を進む
      expect(decide('r3', [enemyAt('E:off', 2.5, 7.5)], self, { kind: 'hold' })).toEqual(left);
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

  it('持ち場が本陣の前の部隊は、本陣から外れた敵には動かず、本陣に近づいた敵だけを迎え撃つ', () => {
    const run = (path: { x: number; y: number }[]) => runBattle({
      player: soloArmy([{ id: 'g', type: 'spear', pos: { x: 5, y: 1.5 }, commanderId: G, traits: POST }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 8, y: 8 }, path, reaction: 'hold' }]),
    }, makeConfig({ timeLimit: 30 }), COMMANDERS);

    // 本陣から 3 マスより遠くで止まる敵：その場を動かない
    const passing = run([{ x: 9, y: 4 }]);
    expect(passing.reason).toBe('timeout');
    for (const frame of passing.frames) expect(frame.units.find((u) => u.id === 'P:g')).toMatchObject({ x: 5, y: 1.5 });

    // 本陣へ向かう敵：3 マス以内に入ってから迎え撃つ
    const raid = run([{ x: 5, y: 0 }]);
    expect(raid).toMatchObject({ winner: 'player', reason: 'annihilation' });
    const attack = raid.events.find((ev) => ev.kind === 'order' && ev.intent.kind === 'attack')!;
    const enemyAt = raid.frames.find((f) => Math.abs(f.time - attack.time) < 1e-9)!.units.find((u) => u.id === 'E:e')!;
    expect(dist(enemyAt, { x: 5, y: 0 })).toBeLessThanOrEqual(3);
    const before = raid.frames.filter((f) => f.time < attack.time - 1e-9);
    for (const frame of before) expect(frame.units.find((u) => u.id === 'P:g')).toMatchObject({ x: 5, y: 1.5 });
  });

  it('持ち場が本陣の前の部隊は、本陣から離れていれば本陣の近くへ戻る', () => {
    const r = runBattle({
      player: soloArmy([{ id: 'g', type: 'spear', pos: { x: 8, y: 3 }, commanderId: G, traits: POST }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 1, y: 9 }, reaction: 'hold' }]),
    }, makeConfig({ timeLimit: 10 }), COMMANDERS);
    const last = r.frames.at(-1)!.units.find((u) => u.id === 'P:g')!;
    expect(dist(last, { x: 5, y: 0 })).toBeCloseTo(2, 1);
    expect(r.events.filter((ev) => ev.kind === 'order').map((ev) => ev.kind === 'order' && ev.intent.kind)).toEqual(['move', 'hold']);
  });

  it('持ち場が本陣の前の部隊は、丸めた戻り先に着いたら待つ', () => {
    for (const pos of [{ x: 6.7, y: 2.7 }, { x: 9, y: 1 }, { x: 2.1, y: 2.4 }, { x: 7.9, y: 2.3 }]) {
      const r = runBattle({
        player: soloArmy([{ id: 'g', type: 'spear', pos, commanderId: G, traits: POST }]),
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

  it('個性は自前の指定だけを読み、武将が書き換えても部隊の個性は変わらない', () => {
    // 継承したプロパティは、検証（traitErrors）と同じく読まない
    expect(resolveTraits(Object.create({ caution: 'bad' }))).toEqual({ caution: 'normal', sight: 'r2', matchup: 'none', support: 'none', protect: 'none', stance: 'push', waiting: 'none', post: 'front' });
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
    expect(seen.get('P:careful')).toEqual({ caution: 'high', sight: 'r2', matchup: 'none', support: 'none', protect: 'none', stance: 'push', waiting: 'none', post: 'front' });
    expect(seen.get('P:plain')).toEqual({ caution: 'normal', sight: 'r2', matchup: 'none', support: 'none', protect: 'none', stance: 'push', waiting: 'none', post: 'front' });
    expect(seen.get('E:e')).toEqual({ caution: 'low', sight: 'r2', matchup: 'none', support: 'none', protect: 'none', stance: 'push', waiting: 'none', post: 'front' });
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
      // 相手が見えるように、索敵範囲を一番広くする
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 4, y: 1 }, commanderId: 'recorder', traits: { sight: 'r5' } }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 6, y: 8 }, commanderId: 'recorder', traits: { sight: 'r5' } }]),
    }, makeConfig(), { recorder });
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
  // - 標準型を上下反転した配置 対 分散型（「守り」は、初期配置ではどの敵とも動きが変わらなかったため。#93）
  // 効く個性は、どちらかの盤面で動きが変わり、効かない個性は、どちらの盤面でも変わらないことを確かめる（時間がかかるので盤面は増やさない）
  const boards = [
    { player: () => defaultPlan().army, enemy: 'dango' },
    { player: () => mirrorArmy(getPreset('standard').army), enemy: 'spread' },
  ] as const;
  const bases: [string, TraitSetup][] = [['個性なし', {}], ['待ちあり', WAIT], ['避ける', AVOID], ['持ち場が本陣の前', POST]];
  const changes = (base: TraitSetup, traitId: (typeof TRAIT_IDS)[number], board: (typeof boards)[number]) =>
    new Set(traitLevels(traitId).map((level) => {
      const units = board.player().units.map((unit) => ({ ...unit, commanderId: G, traits: { ...base, [traitId]: level } }));
      // 動き（全フレームの位置・向き・残兵）で比べる。出来事で比べると、狙いの名前が変わるだけでも違いになるため（#96 のレビュー）
      return JSON.stringify(runBattle({ player: { units }, enemy: getPreset(board.enemy).army }, makeConfig(), COMMANDERS).frames);
    })).size > 1;

  it.each(bases.flatMap(([name, base]) => TRAIT_IDS.map((traitId) => [name, traitId, base] as const)))(
    '%s の部隊に %s を付けたとき、効くかどうかのとおりに動きが変わる',
    (_, traitId, base) => {
      const inEffect = traitInEffect(resolveTraits(base), traitId);
      expect(boards.some((board) => changes(base, traitId, board))).toBe(inEffect);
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
    for (const [name, traits] of [['個性なし', {}], ['待ちあり', WAIT], ['避ける', AVOID], ['持ち場が本陣の前', POST]] as const) {
      const units = defaultPlan().army.units.map((unit) => ({ ...unit, traits }));
      const r = runBattle({ player: { units }, enemy: getPreset('standard').army }, makeConfig(), COMMANDERS);
      const aims = r.events.flatMap((ev) => (ev.kind === 'order' && ev.unit.startsWith('P:') ? [ev.aim] : []));
      expect(aims.length).toBeGreaterThan(0);
      used.set(name, new Set(aims.map(String)));
      for (const aim of aims) expect(general.aims).toContain(aim);
    }
    expect(used.get('個性なし')).toEqual(new Set(['raid']));
    expect(used.get('待ちあり')).toEqual(new Set(['wait', 'raid']));
    expect(used.get('避ける')).toEqual(new Set(['raid']));
    expect(used.get('持ち場が本陣の前')).toEqual(new Set(['post']));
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
  const viewFor = (matchupLevel: 'none' | 'm1' | 'm2' | 'm3', enemies: UnitView[], time = 40, base: TraitSetup = {}) => battlefieldViewFor(self, [self, ...enemies], {
    time, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...base, matchup: matchupLevel }), sightRange: 20,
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

  it('避ける部隊にも、持ち場が本陣の前の部隊にも効く（型で縛らない）', () => {
    const enemies = [enemyAt('E:good', 'cavalry', 3)];
    for (const base of [AVOID, POST]) {
      expect(general.decide(viewFor('none', enemies, 40, base))?.aim).not.toBe('matchup');
      expect(general.decide(viewFor('m1', enemies, 40, base))?.aim).toBe('matchup');
    }
  });
});

describe('個性「援護」', () => {
  // 自軍の本陣の近くにいる、交戦していない槍隊
  const self: UnitView = {
    id: 'P:s', side: 'player', type: 'spear', pos: { x: 5, y: 1 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: true,
  };
  const ally = (id: string, x: number, y: number, strength: number, type: UnitView['type'] = 'spear', engaged = true): UnitView =>
    ({ ...self, id, pos: { x, y }, strength, type, engaged });
  const enemy = (id: string, x: number, y: number, strength: number, type: UnitView['type'] = 'spear'): UnitView =>
    ({ ...self, id, side: 'enemy', pos: { x, y }, strength, type, engaged: true });
  const viewFor = (level: 'none' | 's1' | 's2' | 's3', units: UnitView[], me: UnitView = self, base: TraitSetup = {}) => battlefieldViewFor(me, [me, ...units], {
    time: 40, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...base, support: level }), sightRange: 20,
    goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, currentIntent: { kind: 'attack', target: 'E:near' },
  });
  const choice = (level: 'none' | 's1' | 's2' | 's3', units: UnitView[], me: UnitView = self, base: TraitSetup = {}) => {
    const order = general.decide(viewFor(level, units, me, base));
    return [order?.aim, order?.intent.kind === 'attack' && order.intent.target];
  };
  // 自分のすぐ前の敵（一番近い敵）と、4.2 マス先で戦っている左右の味方
  const near = enemy('E:near', 5, 3, 1000);

  it('劣勢な味方が届く範囲にいれば、その味方の周りの敵へ向かう。段階が上がるほど遠くまで助けに行く', () => {
    const units = [near, ally('P:weak', 2, 4, 300), enemy('E:w', 2, 5, 1000)];
    expect(choice('none', units)).toEqual(['raid', false]);
    expect(choice('s1', units)).toEqual(['raid', false]);
    expect(choice('s2', units)).toEqual(['support', 'E:w']);
    expect(choice('s3', units)).toEqual(['support', 'E:w']);
  });

  it('優勢な味方は助けに行かず、劣勢な味方が複数なら一番劣勢な味方を助ける', () => {
    const winning = [ally('P:strong', 8, 4, 1000), enemy('E:s', 8, 5, 300)];
    expect(choice('s3', [near, ...winning])).toEqual(['raid', false]);
    const losing = [ally('P:weak', 2, 4, 300), enemy('E:w', 2, 5, 1000)];
    const worse = [ally('P:weaker', 8, 4, 200), enemy('E:x', 8, 5, 1000)];
    expect(choice('s3', [near, ...losing, ...worse])).toEqual(['support', 'E:x']);
    expect(choice('s3', [near, ...worse, ...losing])).toEqual(['support', 'E:x']);
  });

  it('劣勢の度合いが同じなら、近い味方を助ける（並び順によらない）', () => {
    const far = [ally('P:far', 1, 5, 300), enemy('E:f', 1, 6, 1000)];
    const close = [ally('P:close', 7, 3, 300), enemy('E:c', 7, 4, 1000)];
    expect(choice('s3', [near, ...far, ...close])).toEqual(['support', 'E:c']);
    expect(choice('s3', [near, ...close, ...far])).toEqual(['support', 'E:c']);
  });

  it('劣勢かどうかは、周りの味方の数と、兵種の相性も含めて見積もる', () => {
    // 残兵 300 の味方だけなら劣勢だが、すぐ隣に残兵 800 の味方がいれば、合わせて 1100 で劣勢でない
    expect(choice('s3', [near, ally('P:weak', 2, 4, 300), ally('P:help', 1, 4, 800, 'spear', false), enemy('E:w', 2, 5, 1000)])).toEqual(['raid', false]);
    // 残兵は味方が多くても、相手が有利な兵種（弓は槍に有利）なら劣勢
    expect(choice('s3', [near, ally('P:a', 2, 4, 800), enemy('E:archer', 2, 5, 700, 'archer')])).toEqual(['support', 'E:archer']);
    // 残兵は味方が少なくても、こちらが有利な兵種（槍は騎馬に有利）なら劣勢でない
    expect(choice('s3', [near, ally('P:a', 2, 4, 800), enemy('E:cav', 2, 5, 900, 'cavalry')])).toEqual(['raid', false]);
  });

  it('自分が交戦中なら、劣勢な味方がいても助けに行かない', () => {
    const units = [near, ally('P:weak', 2, 4, 300), enemy('E:w', 2, 5, 1000)];
    expect(choice('s3', units, { ...self, engaged: true })).toEqual(['raid', false]);
  });

  it('援護は相性より先に考える。待ちのある部隊も、動き出したあとは援護する', () => {
    // 有利な騎馬隊が近くにいても、劣勢な味方を先に助ける
    const units = [enemy('E:cav', 5, 2.5, 1000, 'cavalry'), ally('P:weak', 2, 4, 300), enemy('E:w', 2, 5, 1000)];
    const both = (base: TraitSetup) => general.decide(battlefieldViewFor(self, [self, ...units], {
      time: 40, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...base, support: 's3', matchup: 'm3' }), sightRange: 20,
      goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, currentIntent: { kind: 'attack', target: 'E:cav' },
    }))?.aim;
    expect(both({})).toBe('support');
    expect(both(WAIT)).toBe('support');
  });

  it('避ける部隊にも、持ち場が本陣の前の部隊にも効く（型で縛らない）', () => {
    const units = [near, ally('P:weak', 2, 4, 300), enemy('E:w', 2, 5, 1000)];
    for (const base of [AVOID, POST]) expect(choice('s3', units, self, base)).toEqual(['support', 'E:w']);
  });
});

describe('個性「守り」', () => {
  // 自軍の本陣（5, 0）から 4 マスの位置にいる槍隊
  const self: UnitView = {
    id: 'P:s', side: 'player', type: 'spear', pos: { x: 5, y: 4 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const enemy = (id: string, x: number, y: number): UnitView => ({ ...self, id, side: 'enemy', pos: { x, y } });
  type Level = 'none' | 'p1' | 'p2' | 'p3';
  const decide = (base: TraitSetup, level: Level, enemies: UnitView[], me: UnitView = self, time = 40) =>
    general.decide(battlefieldViewFor(me, [me, ...enemies], {
      time, fieldSize: 10, reactionRadius: 1.5, traits: resolveTraits({ ...base, protect: level }), sightRange: 20,
      goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } },
    }));
  const choice = (base: TraitSetup, level: Level, enemies: UnitView[], me?: UnitView, time?: number) => {
    const order = decide(base, level, enemies, me, time);
    return [order?.aim, order?.intent.kind === 'attack' && order.intent.target];
  };
  // 自分の前の敵（一番近い）と、横から自軍の本陣へ回り込む敵（本陣から 4.24 マス）
  const front = enemy('E:front', 5, 6);
  const flank = enemy('E:flank', 2, 3);

  it('守る範囲に入った敵を止めに戻る。段階が上がるほど、本陣から遠い敵まで止めに戻る', () => {
    expect(choice({}, 'none', [front, flank])).toEqual(['raid', false]);
    expect(choice({}, 'p1', [front, flank])).toEqual(['raid', false]);
    expect(choice({}, 'p2', [front, flank])).toEqual(['raid', false]);
    expect(choice({}, 'p3', [front, flank])).toEqual(['defend', 'E:flank']);
  });

  it('自分のほうが本陣から遠い（間に入れない）敵には戻らない', () => {
    const behind: UnitView = { ...self, pos: { x: 5, y: 6.5 } };
    expect(choice({}, 'p3', [enemy('E:front', 5, 8), flank], behind)).toEqual(['raid', false]);
  });

  it('本陣に一番近い敵より自分が本陣から遠ければ、その外側の敵も止めに行かず、基本の狙いに任せる（本陣の目の前の敵を放っておかない）', () => {
    // 本陣から 1.8 マスまで入った敵（自分より内側）と、本陣から 4.24 マスの回り込む敵
    const inside = enemy('E:inside', 4, 1.5);
    expect(choice({}, 'p3', [front, flank, inside])).toEqual(['raid', false]);
    // 持ち場が本陣の前の部隊は、持ち場の決まりどおり、内側の敵を迎え撃つ
    const post: UnitView = { ...self, pos: { x: 5, y: 2 } };
    expect(choice(POST, 'p3', [front, flank, inside], post)).toEqual(['post', 'E:inside']);
    expect(choice(POST, 'none', [front, flank, inside], post)).toEqual(['post', 'E:inside']);
  });

  it('当てはまる敵が複数なら、本陣に一番近い敵を止めに行く（並び順によらない）', () => {
    // 本陣から 4.17 マス（回り込む敵の 4.24 マスより近く、自分の 4 マスより遠い）
    const closer = enemy('E:closer', 8, 2.9);
    expect(choice({}, 'p3', [front, flank, closer])).toEqual(['defend', 'E:closer']);
    expect(choice({}, 'p3', [front, closer, flank])).toEqual(['defend', 'E:closer']);
  });

  it('自分が交戦中なら戻らない', () => {
    expect(choice({}, 'p3', [front, flank], { ...self, engaged: true })).toEqual(['raid', false]);
  });

  it('点数がほかの狙いより高いので、「時機を待つ」、避ける部隊の「敵の本陣を目指す」より先に選ぶ', () => {
    const far = enemy('E:far', 9, 9);
    // 待ちのある部隊：きっかけがなく、まだ待つ場面
    expect(decide(WAIT, 'none', [far, flank], self, 0)?.aim).toBe('wait');
    expect(choice(WAIT, 'p3', [far, flank], self, 0)).toEqual(['defend', 'E:flank']);
    expect(decide(AVOID, 'none', [far, flank])?.aim).toBe('raid');
    expect(choice(AVOID, 'p3', [far, flank])).toEqual(['defend', 'E:flank']);
  });

  it('持ち場が本陣の前の部隊では、持ち場の迎え撃つ範囲（本陣から 3 マス）の外から迫る敵も、守る範囲に入れば止めに行く', () => {
    // 本陣から 2 マスの持ち場で待つ部隊
    const post: UnitView = { ...self, pos: { x: 5, y: 2 } };
    expect(decide(POST, 'none', [front, flank], post)?.intent).toEqual({ kind: 'hold' });
    expect(choice(POST, 'p2', [front, flank], post)).toEqual(['post', false]);
    expect(choice(POST, 'p3', [front, flank], post)).toEqual(['defend', 'E:flank']);
  });

  it('守りは、どの個性の組み合わせの部隊にも効く', () => {
    for (const base of [{}, WAIT, AVOID, POST]) expect(choice(base, 'p3', [front, flank])).toEqual(['defend', 'E:flank']);
  });
});

describe('個性「守り」の段階「迎撃」：本陣への競争の見積もり（#104）', () => {
  const INTERCEPT: TraitSetup = { protect: 'intercept' };
  /** 守りが「迎撃」で、ほかの個性 extra を持つ部隊の個性 */
  const intercept = (extra: TraitSetup = {}) => resolveTraits({ ...INTERCEPT, ...extra });
  // 自軍の本陣（5, 0）から 4 マス、敵の本陣（5, 10）へ 6 マスの位置にいる、守りが「迎撃」の押し通す槍隊
  const self: UnitView = {
    id: 'P:s', side: 'player', type: 'spear', pos: { x: 5, y: 4 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
    traits: intercept(),
  };
  // 味方も、指定がなければ守りが「迎撃」の部隊
  const ally = (id: string, x: number, y: number, extra: Partial<UnitView> = {}): UnitView => ({ ...self, id: `P:${id}`, pos: { x, y }, ...extra });
  // 敵は、自軍の本陣の側（下）を向いて進んでいる
  const enemy = (id: string, x: number, y: number, extra: Partial<UnitView> = {}): UnitView =>
    ({ ...self, id: `E:${id}`, side: 'enemy', pos: { x, y }, heading: -Math.PI / 2, moving: true, ...extra });
  // 自分の個性は、守りが「迎撃」に base を重ねたもの（守りを外すときは base に protect: 'none' を入れる）
  const decide = (others: UnitView[], { base = {}, me = self, time = 5, current }: { base?: TraitSetup; me?: UnitView; time?: number; current?: { intent: OrderIntent; aim: string } } = {}) =>
    general.decide(battlefieldViewFor(me, [me, ...others], {
      time, fieldSize: 10, reactionRadius: 1.5, traits: intercept(base), sightRange: 20,
      goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } }, currentIntent: current?.intent, currentAim: current?.aim,
    }));
  const choice = (others: UnitView[], options?: Parameters<typeof decide>[1]) => {
    const order = decide(others, options);
    return [order?.aim, order?.intent.kind === 'attack' && order.intent.target];
  };
  const chasing = (target: string) => ({ intent: { kind: 'attack', target } as OrderIntent, aim: 'defend' });
  // 左から自軍の本陣へ向かう敵（本陣まで 5.83 マス。自分が敵の本陣に着く 6 マスより近い。本陣への道の上に自分はいない）
  const runner = enemy('run', 2, 5);
  // 敵の本陣の前の守り。自分の道をふさぐ
  const guard = enemy('guard', 5, 9.2);
  // 自分より向かってくる敵に近く、間に入れる味方（敵の道の上にもいない。敵の本陣への道は、守りがいればふさがれる）
  const near = ally('near', 4, 5.2);

  it('向かってくる敵が味方より先に自軍の本陣に着きそうで、まだすれ違う前なら、その敵を止めに行く', () => {
    expect(decide([runner])).toEqual({ aim: 'defend', intent: { kind: 'attack', target: 'E:run' }, path: [{ x: 2, y: 5 }], reaction: 'advance' });
  });

  it('道の空いた味方のほうが先に敵の本陣に着きそうなら、止めに行かず、敵の本陣を目指す', () => {
    expect(choice([runner, ally('lead', 5, 8)])).toEqual(['raid', false]);
  });

  it('道をふさがれた味方は、先に着けるとみなさない', () => {
    expect(choice([runner, ally('lead', 5, 8), guard])).toEqual(['defend', 'E:run']);
  });

  it('敵の本陣へ向かわない味方（持ち場が本陣の前・時機を待っている）は、先に着けるとみなさない', () => {
    expect(choice([runner, ally('lead', 5, 8, { traits: intercept(POST) })])).toEqual(['defend', 'E:run']);
    expect(choice([runner, ally('lead', 5, 8, { traits: intercept(WAIT), aim: 'wait' })])).toEqual(['defend', 'E:run']);
    // 守りが「迎撃」でない味方も、敵の本陣へ向かっていれば、先に着けるとみなす
    expect(choice([runner, ally('lead', 5, 8, { traits: resolveTraits({}) })])).toEqual(['raid', false]);
  });

  it('自軍の本陣への道の上に味方がいる敵は止めに行かない（進む途中で味方と出会う）。持ち場が本陣の前の味方は数えない', () => {
    expect(choice([runner, ally('block', 3.5, 2.5)])).toEqual(['raid', false]);
    expect(choice([runner, ally('block', 3.5, 2.5, { traits: intercept(POST) })])).toEqual(['defend', 'E:run']);
  });

  it('止まっている敵や、自軍の本陣の側を向いていない敵は、本陣へ向かってこないので止めに行かない', () => {
    expect(choice([enemy('run', 2, 5, { moving: false })])).toEqual(['raid', false]);
    expect(choice([enemy('run', 2, 5, { heading: Math.PI / 2 })])).toEqual(['raid', false]);
    // 横向き（右へ進む）でも、自軍の本陣が向きの側（右下）にあれば、向かってくるとみなす
    expect(choice([enemy('run', 2, 5, { heading: 0 })])).toEqual(['defend', 'E:run']);
    expect(choice([enemy('run', 2, 5, { heading: Math.PI })])).toEqual(['raid', false]);
  });

  it('すれ違ったあと（自分のほうが自軍の本陣から遠い）の敵は止めに行かない', () => {
    expect(choice([enemy('run', 3, 2)])).toEqual(['raid', false]);
    // すれ違った敵のほうが本陣に近くても、まだ間に入れる敵を止めに行く
    expect(choice([enemy('past', 3, 2), runner])).toEqual(['defend', 'E:run']);
  });

  it('自分の道の上の敵は止めに行かない（進む途中で出会うので、反応「通り抜ける」に任せる）', () => {
    expect(decide([enemy('run', 5, 7)])).toEqual({ aim: 'raid', intent: { kind: 'goal' }, path: [{ x: 5, y: 10 }], reaction: 'pass' });
    // 右寄りから斜めに進む自分の道の上の敵。その敵の自軍の本陣への道の上には自分がいないが、止めに行かない
    const right: UnitView = { ...self, pos: { x: 8, y: 4 } };
    expect(choice([enemy('run', 5.5, 7)], { me: right })).toEqual(['raid', false]);
  });

  it('交戦中の敵は止めに行かない', () => {
    expect(choice([{ ...runner, engaged: true }])).toEqual(['raid', false]);
  });

  it('止めに行ける味方のうち、その敵に一番近い部隊だけが止めに行く', () => {
    expect(choice([runner, near, guard])).toEqual(['raid', false]);
    expect(choice([runner, self, guard], { me: near })).toEqual(['defend', 'E:run']);
  });

  // 時機を待っている味方は、向かってくる敵が 3 マスまで近づくと動き出すので、ここでは確かめない（開戦時のテストで確かめる）
  it('一番近い味方が止めに行かない部隊（守りが「迎撃」でない・持ち場が本陣の前・交戦中）なら、次に近い部隊が止めに行く', () => {
    for (const extra of [{ traits: resolveTraits({}) }, { traits: resolveTraits({ protect: 'p3' }) }, { traits: intercept(POST) }, { engaged: true }]) {
      expect(choice([runner, ally('near', 4, 5.2, extra), guard])).toEqual(['defend', 'E:run']);
    }
    // 避ける部隊も、守りが「迎撃」なら止めに行く
    expect(choice([runner, ally('near', 4, 5.2, { traits: intercept(AVOID) }), guard])).toEqual(['raid', false]);
  });

  it('開戦時（まだ狙いがない）でも、待ちのある味方は、きっかけが起きるまで敵の本陣へ向かう部隊に数えない', () => {
    // 敵の本陣の近くで、道の空いた、待ちのある味方（向かってくる敵からは 3 マスより遠いので、きっかけは起きていない）
    const waiter = ally('lead', 5, 8, { traits: intercept(WAIT) });
    expect(choice([runner, waiter], { time: 0 })).toEqual(['defend', 'E:run']);
    // きっかけ（30 秒）が起きたら、敵の本陣へ向かう部隊として数える
    expect(choice([runner, waiter], { time: WAIT_PATIENCE })).toEqual(['raid', false]);
  });

  it('同じ距離の部隊が 2 つあれば、どちらが判断しても、id の順で先の部隊が止めに行く', () => {
    // 左右対称の 2 部隊と、その真ん中の上から向かってくる 2 体の敵（守る範囲 5 マスの外）
    // （2 部隊は、敵の本陣への道の上に敵が来ないよう、左右に離して置く）
    const a = ally('a', 2, 4);
    const b = ally('b', 8, 4);
    const front = enemy('front', 5, 5.5);
    const back = enemy('back', 5, 5.7);
    expect(choice([b, front, back, guard], { me: a })).toEqual(['defend', 'E:front']);
    expect(choice([a, front, back, guard], { me: b })).toEqual(['defend', 'E:back']);
  });

  it('向かってくる敵が 2 体なら、自軍の本陣に近い敵から順に、別々の部隊が止めに行く', () => {
    // 右から向かってくる敵（本陣まで 5.83 マス）。味方の道は、敵の本陣の前の守りにふさがれている
    const right = enemy('right', 8, 5);
    expect(choice([runner, right, near, guard])).toEqual(['defend', 'E:right']);
    expect(choice([runner, right, self, guard], { me: near })).toEqual(['defend', 'E:run']);
    // 2 体とも一番近い味方は、先の敵（本陣に近い順で先）だけを受け持ち、もう 1 体は次に近い自分が止めに行く
    const middle = ally('middle', 5, 5.6);
    expect(choice([runner, right, middle, guard], { me: middle })).toEqual(['defend', 'E:run']);
    expect(choice([runner, right, middle, guard])).toEqual(['defend', 'E:right']);
  });

  it('止めに行っている部隊は、ほかの味方のほうが近くなっても、その敵の道の上に入っても、止めに行き続ける', () => {
    // 自分が止めに行っている間は、より近い味方がいても続け、その味方は（自分が止めに行っているのを見て）向かわない
    expect(choice([runner, near, guard], { current: chasing('E:run') })).toEqual(['defend', 'E:run']);
    expect(choice([runner, { ...self, aim: 'defend', target: 'E:run' }, guard], { me: near })).toEqual(['raid', false]);
    // 自分の道の上（ふつうは通り抜けるに任せる）に入った敵
    expect(choice([enemy('run', 5, 7)], { current: chasing('E:run') })).toEqual(['defend', 'E:run']);
    // すれ違ったら、やめる
    expect(choice([enemy('run', 3, 2)], { current: chasing('E:run') })).toEqual(['raid', false]);
  });

  it('止めに行っている間は、見積もりが少し逆になっても止めに行き続ける', () => {
    // 道の空いた味方が敵の本陣まで 5.41 マス（向かってくる敵の 5.83 マスより短い）
    const lead = ally('lead', 8, 5.5);
    expect(choice([runner, lead])).toEqual(['raid', false]);
    expect(choice([runner, lead], { current: chasing('E:run') })).toEqual(['defend', 'E:run']);
    // 差が INTERCEPT_KEEP（1 マス）を超えたら、本陣を目指す
    expect(choice([runner, ally('lead', 5, 6)], { current: chasing('E:run') })).toEqual(['raid', false]);
  });

  it('守りが「迎撃」でない部隊・持ち場が本陣の前の部隊・時機を待っている部隊・交戦中の部隊は止めに行かない', () => {
    for (const protect of ['none', 'p1', 'p2', 'p3'] as const) expect(choice([runner], { base: { protect } })).toEqual(['raid', false]);
    expect(decide([runner], { base: POST })?.aim).toBe('post');
    expect(decide([runner], { base: WAIT, time: 0 })?.aim).toBe('wait');
    expect(choice([runner], { me: { ...self, engaged: true } })).toEqual(['raid', false]);
    // 避ける部隊も、守りが「迎撃」なら止めに行く（個性として付けたときだけ動くので、除く理由がない）
    expect(choice([runner], { base: AVOID })).toEqual(['defend', 'E:run']);
  });

  it('「迎撃」は、3 と同じ範囲（5 マス）で、本陣に迫った敵を止めに戻る', () => {
    // 自軍の本陣から 1 マスの自分と、本陣から 4.5 マスで止まっている敵（走る敵ではないので、競争の見積もりでは止めに行かない）
    const me: UnitView = { ...self, pos: { x: 5, y: 1 } };
    const inside = enemy('in', 5, 4.5, { moving: false });
    for (const protect of ['p3', 'intercept'] as const) expect(choice([inside], { me, base: { protect } })).toEqual(['defend', 'E:in']);
    // 2 の範囲（4 マス）では戻らない
    expect(choice([inside], { me, base: { protect: 'p2' } })).toEqual(['raid', false]);
  });

  it('守る範囲の中の敵を止めに戻る部隊は、走る敵の担当にしない（ほかの「迎撃」の部隊が止めに行く）', () => {
    // 左下の自分は、本陣から 4.5 マスで止まっている敵（範囲の守りで戻る相手）を受け持つ
    const me: UnitView = { ...self, pos: { x: 1, y: 0.5 } };
    const inside = enemy('in', 5, 4.5, { moving: false });
    // 左端から自軍の本陣へ向かう走る敵。自分のほうが「迎撃」の味方 y より近いが、自分は範囲の中の敵で手がふさがっているので、y が止めに行く
    // （自分を担当にすると、自分は範囲の中の敵を選び、y は担当がいるとみなして、走る敵を誰も止めなくなる）
    const left = enemy('left', 0.5, 5.1);
    const y = ally('y', 8, 4);
    expect(choice([inside, left, y, guard], { me })).toEqual(['defend', 'E:in']);
    expect(choice([inside, me, left, guard], { me: y })).toEqual(['defend', 'E:left']);
  });

  it('援護・相性の狙いより先に選ぶ（本陣を取られると負けるため）', () => {
    const cavalry: UnitView = { ...enemy('cav', 7, 5), type: 'cavalry' };
    expect(decide([cavalry], { base: { matchup: 'm3' } })?.aim).toBe('matchup');
    expect(choice([cavalry, runner], { base: { matchup: 'm3' } })).toEqual(['defend', 'E:run']);
  });
});

describe('索敵範囲（#125）：武将は、見えている敵に対してだけ考えて動く', () => {
  const ranges = makeConfig().sightRange;
  const self: UnitView = {
    id: 'P:me', side: 'player', type: 'spear', pos: { x: 5, y: 3 }, heading: Math.PI / 2, strength: 1000, engaged: false, contacted: false,
  };
  const unit = (id: string, side: 'player' | 'enemy', type: UnitView['type'], x: number, y: number, extra: Partial<UnitView> = {}): UnitView =>
    ({ ...self, id, side, type, pos: { x, y }, ...extra });
  const view = (units: UnitView[], traits: TraitSetup, me: UnitView = self) => {
    const resolved = resolveTraits(traits);
    return battlefieldViewFor(me, [me, ...units], {
      time: 40, fieldSize: 10, reactionRadius: 1.5, traits: resolved, sightRange: ranges[resolved.sight],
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
    // 槍に有利な騎馬が 5 マス先（2 の 4 マスには見えず、3 の 5.5 マスには見える）
    const cavalry = unit('E:c', 'enemy', 'cavalry', 8, 7);
    expect(general.decide(view([cavalry], { matchup: 'm3', sight: 'r2' }))?.aim).toBe('raid');
    expect(general.decide(view([cavalry], { matchup: 'm3', sight: 'r3' }))).toMatchObject({ aim: 'matchup', intent: { kind: 'attack', target: 'E:c' } });
  });

  it('援護：劣勢な味方の相手の敵が見えていなければ助けに行かず、見えていれば助けに行く', () => {
    // 味方の槍は 4.5 マス先で、槍に強い弓と戦っている（味方の様子は分かるが、弓は 2 の 4 マスでは見えない）
    const ally = unit('P:ally', 'player', 'spear', 5, 7.5, { engaged: true, contacted: true });
    const archer = unit('E:a', 'enemy', 'archer', 5, 8.4, { engaged: true, contacted: true });
    expect(general.decide(view([ally, archer], { support: 's3', sight: 'r2' }))?.aim).toBe('raid');
    expect(general.decide(view([ally, archer], { support: 's3', sight: 'r3' }))).toMatchObject({ aim: 'support', intent: { kind: 'attack', target: 'E:a' } });
  });

  it('守り：本陣に迫った敵でも、見えていなければ止めに戻らず、見えていれば止めに戻る', () => {
    // 自分は本陣のすぐ前。右から来た敵は、本陣から 4.9 マス（守る範囲 5 マスの中）で、自分から 4.7 マス（2 の 4 マスには見えない）
    const near: UnitView = { ...self, pos: { x: 5, y: 0.5 } };
    const far = unit('E:far', 'enemy', 'cavalry', 9.5, 2);
    expect(Math.hypot(9.5 - 5, 2 - 0.5)).toBeGreaterThan(ranges.r2);
    expect(general.decide(view([far], { protect: 'p3', sight: 'r2' }, near))?.aim).toBe('raid');
    expect(general.decide(view([far], { protect: 'p3', sight: 'r3' }, near))).toMatchObject({ aim: 'defend', intent: { kind: 'attack', target: 'E:far' } });
  });

  it('見えていない、道をふさぐ敵は、道を選ぶときに数えない', () => {
    // まっすぐの道の右寄り、4.66 マス先の敵（2 の 4 マスには見えず、3 の 5.5 マスには見える）
    const blocker = unit('E:b', 'enemy', 'spear', 6.2, 7.5);
    expect(general.decide(view([blocker], { sight: 'r2' }))?.intent).toEqual({ kind: 'goal' });
    expect(general.decide(view([blocker], { sight: 'r3' }))?.intent).toEqual({ kind: 'move', point: { x: 4.5, y: 7.5 } });
  });
});
