import { describe, expect, it } from 'vitest';
import {
  battlefieldViewFor,
  dist,
  makeConfig,
  runBattle,
  Simulation,
  validateArmy,
  type BattleSetup,
  type Commander,
  type UnitView,
} from '../src/core';
import { COMMANDERS } from '../src/data/commanders';
import { getPreset, mirrorArmy } from '../src/data/presets';
import { soloArmy } from './helpers';

const unitOf = (sim: Simulation, id: string) => sim.frames.at(-1)!.units.find((u) => u.id === id);

describe('武将', () => {
  it('突撃型は敵を見つける前から一番近い敵へ向かう', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: 'charger' }]),
      enemy: soloArmy([
        { id: 'far', type: 'spear', pos: { x: 8, y: 8 }, reaction: 'hold' },
        { id: 'near', type: 'spear', pos: { x: 1, y: 9 }, reaction: 'hold' },
      ]),
    };
    const cfg = makeConfig();
    const sim = new Simulation(setup, cfg, COMMANDERS);
    for (let i = 0; i < 2 / cfg.dt; i++) sim.step();
    const unit = unitOf(sim, 'P:a')!;
    // 2 秒で一番近い敵へ速さ×時間だけ近づいている（索敵範囲 1.5 にはまだ入らない）
    const before = dist({ x: 2, y: 2 }, { x: 1, y: 9 });
    expect(dist(unit, { x: 1, y: 9 })).toBeCloseTo(before - cfg.speed * 2, 6);
    expect(sim.events.filter((ev) => ev.kind === 'order')).toEqual([
      { time: 0, kind: 'order', unit: 'P:a', intent: { kind: 'attack', target: 'E:near' }, reaction: 'advance' },
    ]);
  });

  it('突撃型は敵がいなければ敵の本陣へ向かう', () => {
    const self: UnitView = {
      id: 'P:a', side: 'player', type: 'spear', pos: { x: 2, y: 2 }, heading: 0, strength: 1000, engaged: false, contacted: false,
    };
    const view = battlefieldViewFor(self, [self], {
      time: 0, fieldSize: 10, sightRadius: 1.5, goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } },
    });
    expect(COMMANDERS.charger.decide(view)).toEqual({ intent: { kind: 'goal' }, path: [{ x: 5, y: 10 }], reaction: 'advance' });
  });

  it('待機型は味方の接敵まで動かず、接敵のあとに動き出す', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'w', type: 'archer', pos: { x: 5, y: 1 }, commanderId: 'waiter' },
        { id: 'c', type: 'spear', pos: { x: 5, y: 3 }, commanderId: 'charger' },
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
      [contact.time, 'attack', 'advance'],
    ]);
  });

  it('待機型は敵が3マスまで近づくと動き出す', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'w', type: 'archer', pos: { x: 5, y: 1 }, commanderId: 'waiter' }]),
      enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 8 }, path: [{ x: 5, y: 0 }] }]),
    };
    const r = runBattle(setup, makeConfig(), COMMANDERS);
    const moved = r.events.find((ev) => ev.kind === 'order' && ev.intent.kind === 'attack')!;
    const frame = r.frames.find((f) => Math.abs(f.time - moved.time) < 1e-9)!;
    const enemy = frame.units.find((u) => u.id === 'E:e')!;
    // 判断は 0.5 秒ごとなので、3 マスを切ってから 0.5 秒以内に動き出す
    expect(dist(enemy, { x: 5, y: 1 })).toBeLessThanOrEqual(3);
    expect(dist(enemy, { x: 5, y: 1 })).toBeGreaterThan(3 - makeConfig().speed * 0.5 - 1e-6);
  });

  it('待機型は一度動き出したら、きっかけが消えても待機に戻らない', () => {
    const self: UnitView = {
      id: 'P:w', side: 'player', type: 'archer', pos: { x: 5, y: 1 }, heading: 0, strength: 1000, engaged: false, contacted: false,
    };
    const enemy: UnitView = { ...self, id: 'E:e', side: 'enemy', pos: { x: 5, y: 9 } };
    const context = { time: 10, fieldSize: 10, sightRadius: 1.5, goals: { player: { x: 5, y: 0 }, enemy: { x: 5, y: 10 } } };
    // 接敵した味方は撃破され、敵も 3 マスより遠い
    expect(COMMANDERS.waiter.decide(battlefieldViewFor(self, [self, enemy], context))?.intent).toEqual({ kind: 'hold' });
    const moving = battlefieldViewFor(self, [self, enemy], { ...context, currentIntent: { kind: 'attack', target: 'E:x' } });
    expect(COMMANDERS.waiter.decide(moving)).toEqual({ intent: { kind: 'attack', target: 'E:e' }, path: [{ x: 5, y: 9 }], reaction: 'advance' });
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
      { id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: 'charger', path: [{ x: 2, y: 3, id: 'p1' }] },
      { id: 'b', type: 'spear', pos: { x: 8, y: 2 }, path: [{ x: 8, y: 3 }], marchStart: { kind: 'arrival', allyId: 'a', waypointId: 'p1' } },
    ]);
    expect(validateArmy(army, 'player', makeConfig(), COMMANDERS)).toEqual(['武将の付いた部隊の到着は進軍の合図にできない: b']);
  });

  it('武将の付いた部隊は開戦前の経路の行動履歴を残さない', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: 'charger', path: [{ x: 2, y: 3 }] },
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
    expect(validateArmy(soloArmy([{ id: 'a', type: 'spear', pos: { x: 2, y: 2 }, commanderId: 'charger' }]), 'player', makeConfig()))
      .toEqual(['存在しない武将: a (charger)']);
    const setup: BattleSetup = { player: army, enemy: soloArmy([{ id: 'e', type: 'spear', pos: { x: 5, y: 9 } }]) };
    expect(() => runBattle(setup, makeConfig(), COMMANDERS)).toThrow('存在しない武将');
  });

  it('決定性：武将の付いた 10 対 10 を 2 回実行すると完全一致する', () => {
    const player = mirrorArmy(getPreset('standard').army);
    player.units.forEach((unit, i) => {
      unit.commanderId = i < 7 ? 'charger' : 'waiter';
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
