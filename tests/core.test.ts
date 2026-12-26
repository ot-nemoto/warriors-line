import { describe, expect, it } from 'vitest';
import { angleMultiplier, BEATS, matchup, matchupMultiplier, OBJECTIVE_IDS, ROLE_IDS, roleOf, ROLES, roleSetup, runBattle, Simulation, TRAIT_IDS, traitLevels, type ArmySetup, type BattleSetup, type Commander, type OrderIntent, type Reaction, type TraitSetup, type UnitSetup, type UnitType } from '../src/core';
import { COMMANDERS } from '../src/data/commanders';
import { getPreset, mirrorArmy, PRESETS } from '../src/data/presets';
import { makeConfig, soloArmy } from './helpers';

/** 移動の向きを瞬時に変える。旋回と関係のない仕組み（経路・合図・狼煙・回り込みの形）を調べるテストで使う */
const INSTANT_TURN = Infinity;

/** 中央で正面からぶつかる 1 対 1 */
function duel(p: UnitType, e: UnitType): BattleSetup {
  return {
    player: soloArmy([{ id: 'a', type: p, pos: { x: 5, y: 3 }, path: [{ x: 5, y: 10 }] }]),
    enemy: soloArmy([{ id: 'b', type: e, pos: { x: 5, y: 7 }, path: [{ x: 5, y: 0 }] }]),
  };
}

function combatDuration(r: ReturnType<typeof runBattle>): number {
  const contact = r.events.find((ev) => ev.kind === 'contact')!;
  const last = r.events.filter((ev) => ev.kind === 'destroyed').at(-1)!;
  return last.time - contact.time;
}

describe('段階1：戦闘コア', () => {
  it('同兵種 1 対 1：約 10 秒で両方とも消滅する', () => {
    for (const mode of ['split', 'all', 'single'] as const) {
      const r = runBattle(duel('spear', 'spear'), makeConfig({ damageMode: mode }));
      expect(r.reason).toBe('annihilation');
      expect(r.winner).toBe('draw');
      expect(r.survivors).toEqual({ player: 0, enemy: 0 });
      expect(combatDuration(r)).toBeCloseTo(10, 1);
    }
  });

  it('有利な相性 1 対 1：約 6.7 秒で決着し、勝者は約 550 人残る', () => {
    const cases: [UnitType, UnitType][] = [
      ['spear', 'cavalry'],
      ['cavalry', 'archer'],
      ['archer', 'spear'],
    ];
    for (const [win, lose] of cases) {
      const r = runBattle(duel(win, lose), makeConfig());
      expect(r.winner).toBe('player');
      expect(r.reason).toBe('annihilation');
      expect(combatDuration(r)).toBeCloseTo(1000 / 150, 1);
      expect(r.remaining.player).toBeGreaterThan(540);
      expect(r.remaining.player).toBeLessThan(560);
      // 逆の立場（敵側が有利）でも同じ
      const r2 = runBattle(duel(lose, win), makeConfig());
      expect(r2.winner).toBe('enemy');
      expect(r2.remaining.enemy).toBeCloseTo(r.remaining.player, 6);
    }
  });

  it('守りのいない本陣へ直進する部隊が、距離÷速度の時間で到達して勝利する', () => {
    const cfg = makeConfig();
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'cavalry', pos: { x: 5, y: 3 }, path: [{ x: 5, y: 10 }] }]),
      // 索敵範囲に入らない隅で待機する敵
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 0, y: 10 }, reaction: 'hold' }]),
    };
    const r = runBattle(setup, cfg);
    expect(r.winner).toBe('player');
    expect(r.reason).toBe('goal');
    // 中心 (5,10)・半径 1 のゴール円の縁 y=9 まで距離 6
    const expected = (10 - cfg.goalRadius - 3) / cfg.speed;
    expect(r.time).toBeCloseTo(expected, 6);
    expect(r.remaining.player).toBe(1000);
  });

  it('既定の索敵範囲では敵が1.5マス離れている時点で両軍が発見する', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 4 } }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 5, y: 5.51 } }]),
    };
    const cfg = makeConfig({ deployDepth: 5, timeLimit: 0.1 });
    expect(runBattle(setup, cfg).events).toEqual([]);
    setup.enemy.units[0].pos.y = 5.5;
    const result = runBattle(setup, cfg);
    expect(result.events).toEqual([
      { kind: 'reactStart', time: 0, unit: 'P:a', target: 'E:b', reaction: 'advance' },
      { kind: 'reactStart', time: 0, unit: 'E:b', target: 'P:a', reaction: 'advance' },
    ]);
  });

  it('接敵で生まれた狼煙が近い部隊から順に届き、最大半径で止まる', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'contact', type: 'spear', pos: { x: 5, y: 4 }, reaction: 'hold' },
        { id: 'near', type: 'spear', pos: { x: 3.55, y: 4 }, reaction: 'hold' },
        { id: 'edge', type: 'spear', pos: { x: 2.5, y: 4.5 }, reaction: 'hold' },
        { id: 'outside', type: 'spear', pos: { x: 8.015, y: 4.5 }, path: [{ x: 7, y: 4.5 }], reaction: 'hold' },
      ]),
      enemy: soloArmy([
        { id: 'contact', type: 'spear', pos: { x: 5, y: 5 }, reaction: 'hold' },
        { id: 'near', type: 'spear', pos: { x: 5, y: 6 }, reaction: 'hold' },
      ]),
    };
    const cfg = makeConfig({ deployDepth: 5, timeLimit: 3 });
    const result = runBattle(setup, cfg);
    const firstAlert = (id: string) => result.frames.find((frame) => frame.units.some((u) => u.id === id && u.alerted));
    expect(result.frames[0].ripples).toEqual([]);
    expect(result.frames[1].ripples).toEqual([{ center: { x: 5, y: 4.5 }, radius: 0.2 }]);
    expect(firstAlert('P:near')?.time).toBeCloseTo(0.4, 6);
    expect(firstAlert('E:near')?.time).toBeCloseTo(0.4, 6);
    expect(firstAlert('P:edge')?.time).toBeCloseTo(0.65, 6);
    // 波紋は0.625秒で止まり、この部隊はその後で半径内に入る。
    expect(result.frames[13].units.find((u) => u.id === 'P:outside')!.x).toBeCloseTo(7.495, 6);
    expect(firstAlert('P:outside')).toBeUndefined();
    expect(result.events).toContainEqual(expect.objectContaining({
      kind: 'reactStart', unit: 'P:near', target: 'E:contact', reaction: 'hold', source: 'ripple',
    }));
    expect(result.frames[13].ripples[0].radius).toBe(2.5);
    expect(result.frames[14].ripples).toEqual([]);
    expect(result.frames.at(-1)!.units.every((u) => !u.alerted)).toBe(true);

    const disabled = runBattle(setup, { ...cfg, battleRippleRadius: 0 });
    expect(disabled.frames.every((frame) => !frame.ripples.length && frame.units.every((u) => !u.alerted))).toBe(true);
    expect(disabled.events.some((e) => e.kind === 'reactStart' && e.unit === 'P:near')).toBe(false);

    // 波紋が止まるまでに進軍を終えた場合は、同じステップ内の静止時間も考慮する。
    setup.player.units[3].pos.x = 7.995;
    setup.player.units[3].path = [{ x: 7.499, y: 4.5 }];
    const arrived = runBattle(setup, cfg);
    expect(arrived.frames[13].units.find((u) => u.id === 'P:outside')).toMatchObject({ alerted: true });
    expect(arrived.events).toContainEqual(expect.objectContaining({
      kind: 'reactStart', unit: 'P:outside', target: 'E:contact', reaction: 'hold', source: 'ripple',
    }));
  });

  it('狼煙だけを受けた部隊は指示に従い、進む部隊は表示が消えても追って攻撃する', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 4 }, reaction: 'hold' },
        { id: 'support', type: 'archer', pos: { x: 1.5, y: 4 }, reaction: 'advance' },
      ]),
      enemy: soloArmy([{ id: 'front', type: 'spear', pos: { x: 5, y: 5 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, deployDepth: 5, battleRippleRadius: 4, timeLimit: 5.5 });
    for (const reaction of ['advance', 'hold', 'retreat'] as const) {
      setup.player.units[1].reaction = reaction;
      const result = runBattle(setup, cfg);
      const support = result.frames.at(-1)!.units.find((u) => u.id === 'P:support')!;
      const enemy = result.frames.at(-1)!.units.find((u) => u.id === 'E:front')!;
      expect(result.events).toContainEqual(expect.objectContaining({
        kind: 'reactStart', unit: 'P:support', target: 'E:front', reaction, source: 'ripple',
      }));
      if (reaction === 'advance') {
        expect(result.events).toContainEqual(expect.objectContaining({
          kind: 'contact', a: 'P:support', b: 'E:front', time: expect.any(Number),
        }));
        expect(enemy.strength).toBeLessThan(cfg.unitStrength - cfg.baseDamagePerSec * cfg.timeLimit);
      } else if (reaction === 'hold') {
        expect(support).toMatchObject({ x: 1.5, y: 4 });
      } else {
        expect(support.x).toBeLessThan(1);
        expect(support.y).toBeLessThan(4);
      }
    }
  });

  it('未完了の進軍矢印は狼煙に優先し、経路完了後にまだ有効なら反応する', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 4 }, reaction: 'hold' },
        { id: 'march', type: 'archer', pos: { x: 3, y: 4 }, path: [{ x: 3, y: 3 }], reaction: 'hold' },
      ]),
      enemy: soloArmy([{ id: 'front', type: 'spear', pos: { x: 5, y: 5 }, reaction: 'hold' }]),
    };
    const result = runBattle(setup, makeConfig({ deployDepth: 5, timeLimit: 3 }));
    const firstAlert = result.frames.find((frame) => frame.units.some((u) => u.id === 'P:march' && u.alerted));
    expect(firstAlert?.time).toBeLessThan(1.25);
    expect(result.events.filter((e) => e.kind === 'reactStart' && e.unit === 'P:march')).toEqual([
      { time: 1.25, kind: 'reactStart', unit: 'P:march', target: 'E:front', reaction: 'hold', source: 'ripple' },
    ]);
    expect(result.frames.at(-1)!.units.find((u) => u.id === 'P:march')).toMatchObject({ x: 3, y: 3 });
  });

  it('経路完了と同じステップで届いた狼煙も追跡先の選択に使う', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'left', type: 'spear', pos: { x: 3.7, y: 4 }, reaction: 'hold' },
        { id: 'right', type: 'spear', pos: { x: 7.7, y: 4 }, reaction: 'hold' },
        { id: 'march', type: 'spear', pos: { x: 4.72, y: 4 }, path: [{ x: 5.15, y: 4 }], reaction: 'advance' },
      ]),
      enemy: soloArmy([
        { id: 'left', type: 'spear', pos: { x: 2.7, y: 4 }, reaction: 'hold' },
        { id: 'right', type: 'spear', pos: { x: 6.7, y: 4 }, reaction: 'hold' },
      ]),
    };
    const result = runBattle(setup, makeConfig({ deployDepth: 7, timeLimit: 1 }));
    const reactions = result.events.filter((e) => e.kind === 'reactStart' && e.unit === 'P:march');
    expect(reactions[0]).toMatchObject({ time: 0.55, target: 'E:right', source: 'ripple' });
  });

  it('計算ステップの境界直後に波紋が止まっても最大半径にいる部隊に届く', () => {
    const radius = 2.400003;
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5.5, y: 4 }, reaction: 'hold' },
        { id: 'edge', type: 'spear', pos: { x: 5 + radius, y: 4 }, reaction: 'hold' },
      ]),
      enemy: soloArmy([{ id: 'front', type: 'spear', pos: { x: 4.5, y: 4 }, reaction: 'hold' }]),
    };
    const result = runBattle(setup, makeConfig({ deployDepth: 7, timeLimit: 1, battleRippleRadius: radius }));
    expect(result.frames[13].ripples[0]?.radius).toBe(radius);
    expect(result.frames[13].units.find((u) => u.id === 'P:edge')?.alerted).toBe(true);
    expect(result.frames[14].ripples).toEqual([]);
  });

  it('計算ステップの途中で波紋を横切った部隊にも届く', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 4 }, reaction: 'hold' },
        { id: 'march', type: 'spear', pos: { x: 1, y: 3 }, path: [{ x: 9, y: 3 }], reaction: 'hold' },
      ]),
      enemy: soloArmy([{ id: 'front', type: 'spear', pos: { x: 5, y: 5 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ deployDepth: 5, dt: 2, speed: 4, battleRippleSpeed: 1.8, battleRippleRadius: 3.6, timeLimit: 4 });
    const result = runBattle(setup, cfg);
    expect(result.frames[1].units.find((unit) => unit.id === 'P:march')).toMatchObject({ x: 9, y: 3, alerted: true });
    expect(result.events).toContainEqual(expect.objectContaining({
      kind: 'reactStart', time: 2, unit: 'P:march', target: 'E:front', source: 'ripple',
    }));
    const expired = runBattle(setup, { ...cfg, battleAlertDuration: 0.5 });
    expect(expired.frames[1].units.find((unit) => unit.id === 'P:march')).toMatchObject({ alerted: false });
    expect(expired.events.some((event) => event.kind === 'reactStart' && event.unit === 'P:march')).toBe(false);
  });

  it('狼煙が届く前に交戦相手が撃破された場合は危機を表示しない', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'archer', pos: { x: 5, y: 4 }, reaction: 'hold' },
        { id: 'support', type: 'spear', pos: { x: 3, y: 4 }, reaction: 'advance' },
      ]),
      enemy: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 5 } },
        { id: 'reserve', type: 'spear', pos: { x: 9, y: 7 }, reaction: 'hold' },
      ]),
    };
    const result = runBattle(setup, makeConfig({ deployDepth: 5, unitStrength: 4, timeLimit: 0.8 }));
    expect(result.events).toContainEqual({ kind: 'destroyed', unit: 'E:front', time: 0.05 });
    expect(result.frames.some((frame) => frame.units.some((u) => u.id === 'P:support' && u.alerted))).toBe(false);
    expect(result.events.some((e) => e.kind === 'reactStart' && e.unit === 'P:support')).toBe(false);

    // 最初に届くのが撃破より早ければ、同じステップでも感知の印は残る。
    setup.player.units[1].pos.x = 3.3;
    const reached = runBattle(setup, makeConfig({ deployDepth: 5, unitStrength: 64, timeLimit: 0.8 }));
    const firstAlert = reached.frames.find((frame) => frame.units.some((u) => u.id === 'P:support' && u.alerted));
    expect(firstAlert?.time).toBeCloseTo(0.45, 6);
    expect(reached.events).toContainEqual({ kind: 'destroyed', unit: 'E:front', time: 0.45 });
    expect(reached.events.some((e) => e.kind === 'reactStart' && e.unit === 'P:support')).toBe(false);
  });

  it('索敵範囲から外れた敵も狼煙を頼りに追い続ける', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: '0', type: 'spear', pos: { x: 3.692, y: 4.485 }, reaction: 'advance' },
        { id: '1', type: 'spear', pos: { x: 4.450, y: 5.435 }, reaction: 'retreat' },
        { id: '2', type: 'spear', pos: { x: 3.203, y: 5.709 }, reaction: 'advance' },
        { id: '3', type: 'spear', pos: { x: 6.490, y: 5.218 }, reaction: 'hold' },
      ]),
      enemy: soloArmy([
        { id: '0', type: 'spear', pos: { x: 5.808, y: 4.577 }, reaction: 'hold' },
        { id: '1', type: 'spear', pos: { x: 7.104, y: 6.138 }, reaction: 'advance' },
        { id: '2', type: 'spear', pos: { x: 5.778, y: 5.713 }, reaction: 'advance' },
        { id: '3', type: 'spear', pos: { x: 4.814, y: 4.103 }, reaction: 'hold' },
      ]),
    };
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, deployDepth: 7, dt: 0.1, unitStrength: 100, battleRippleRadius: 4, battleAlertDuration: 0.5, timeLimit: 5 });
    const result = runBattle(setup, cfg);
    const trackingEnds = result.events.filter((e) => e.kind === 'reactEnd' && e.unit === 'P:2' && e.target === 'E:2');
    expect(trackingEnds).toEqual([expect.objectContaining({ why: 'destroyed' })]);
  });

  it('狼煙で追い始めた敵は直接索敵を挟んでも援護の追跡を続ける', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: '0', type: 'spear', pos: { x: 3.494, y: 4.358 }, reaction: 'advance' },
        { id: '1', type: 'spear', pos: { x: 4.353, y: 5.382 }, reaction: 'retreat' },
        { id: '2', type: 'spear', pos: { x: 2.999, y: 5.468 }, reaction: 'advance' },
        { id: '3', type: 'spear', pos: { x: 6.201, y: 5.111 }, reaction: 'hold' },
      ]),
      enemy: soloArmy([
        { id: '0', type: 'spear', pos: { x: 6.134, y: 4.616 }, reaction: 'hold' },
        { id: '1', type: 'spear', pos: { x: 7.018, y: 6.021 }, reaction: 'advance' },
        { id: '2', type: 'spear', pos: { x: 5.453, y: 5.867 }, reaction: 'advance' },
        { id: '3', type: 'spear', pos: { x: 4.804, y: 4.453 }, reaction: 'hold' },
      ]),
    };
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, deployDepth: 7, dt: 0.1, unitStrength: 100, battleRippleRadius: 4, battleAlertDuration: 0.5, timeLimit: 5 });
    const result = runBattle(setup, cfg);
    expect(result.events).toContainEqual(expect.objectContaining({
      kind: 'reactStart', unit: 'P:2', target: 'E:2', source: 'ripple',
    }));
    expect(result.events.some((e) => e.kind === 'reactEnd' && e.unit === 'P:2' && e.target === 'E:2' && e.why === 'lost')).toBe(false);
  });

  it('狼煙で援護に向かった部隊は別の敵を索敵しても追跡先を維持する', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 4.5 }, reaction: 'hold' },
        { id: 'support', type: 'spear', pos: { x: 3, y: 4.5 }, reaction: 'advance' },
      ]),
      enemy: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 5.5 }, reaction: 'hold' },
        { id: 'near', type: 'spear', pos: { x: 4, y: 5.9 }, reaction: 'hold' },
      ]),
    };
    const result = runBattle(setup, makeConfig({ deployDepth: 5, timeLimit: 4 }));
    const reactions = result.events.filter((event) => event.kind === 'reactStart' && event.unit === 'P:support');
    expect(reactions).toEqual([expect.objectContaining({ target: 'E:front', source: 'ripple' })]);
    expect(result.events.some((event) => event.kind === 'reactEnd' && event.unit === 'P:support')).toBe(false);
    expect(result.events).toContainEqual(expect.objectContaining({ kind: 'contact', a: 'P:support', b: 'E:near' }));
  });

  it('決定性：同じ入力で 2 回実行すると完全一致する', () => {
    const setup = tenVsTen();
    for (const mode of ['split', 'all', 'single'] as const) {
      const a = runBattle(setup, makeConfig({ damageMode: mode }));
      const b = runBattle(structuredClone(setup), makeConfig({ damageMode: mode }));
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
  });
});

describe('進軍のタイミング', () => {
  it('1本の経路のAからBは開戦10秒後に、BからCは味方の接敵後に進む', () => {
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, speed: 0.5, timeLimit: 15 });
    const result = runBattle({
      player: soloArmy([
        { id: 'u1', type: 'spear', pos: { x: 8, y: 2.5 }, path: [{ x: 8, y: 9.5 }] },
        { id: 'u2', type: 'archer', pos: { x: 1, y: 2 }, path: [
          { x: 1, y: 2.5, name: 'A', next: { kind: 'time', seconds: 10 } },
          { x: 1, y: 3, name: 'B', next: { kind: 'contact', allyId: 'u1' } },
          { x: 2, y: 3, name: 'C' },
        ] },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 8, y: 9.5 }, reaction: 'hold' }]),
    }, cfg);
    const at = (time: number) => result.frames[Math.round(time / cfg.dt)].units.find((u) => u.id === 'P:u2')!;
    expect(at(9.95).y).toBeCloseTo(2.5);
    expect(at(10.05).y).toBeGreaterThan(2.5);
    expect(at(11.5)).toMatchObject({ x: 1, marchWait: { kind: 'contact', allyId: 'P:u1' } });
    const contact = result.events.find((event) => event.kind === 'contact' && event.a === 'P:u1');
    expect(contact?.time).toBeGreaterThan(11.5);
    expect(at(contact!.time).x).toBe(1);
    expect(at(contact!.time + cfg.dt).x).toBeGreaterThan(1);
    expect(at(15).x).toBeCloseTo(2);
  });

  it('同じ位置にある後続の頂点への到着も、成立した合図を次のステップで受けてから記録する', () => {
    const player = soloArmy([
      { id: 'leader', type: 'spear', pos: { x: 1, y: 2 }, path: [{ x: 1, y: 2.02, id: 'A' }] },
      { id: 'relay', type: 'spear', pos: { x: 3, y: 2 }, path: [
        { x: 3, y: 2.02, next: { kind: 'arrival', allyId: 'leader', waypointId: 'A' } },
        { x: 3, y: 2.02, id: 'B' },
      ] },
      { id: 'support', type: 'spear', pos: { x: 5, y: 2 }, path: [{ x: 5, y: 3 }],
        marchStart: { kind: 'arrival', allyId: 'relay', waypointId: 'B' } },
    ]);
    const enemy = soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 9 }, reaction: 'hold' }]);
    const cfg = makeConfig({ speed: 1, timeLimit: 0.2 });
    for (const units of [player.units, [...player.units].reverse()]) {
      const result = runBattle({ player: { units }, enemy }, cfg);
      const at = (frame: number) => result.frames[frame].units.find((unit) => unit.id === 'P:support')!;
      expect(at(1)).toMatchObject({ y: 2, marchWait: { kind: 'arrival', waypointId: 'B' } });
      expect(at(2).y).toBe(2);
      expect(at(3).y).toBeCloseTo(2.05);
    }
  });

  it('現在地と重なる頂点の到着合図も部隊の処理順でずれない', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'ally', type: 'cavalry', pos: { x: 7, y: 2 }, path: [{ x: 7, y: 2, id: 'A' }],
          marchStart: { kind: 'time', seconds: 1 } },
        { id: 'archer', type: 'archer', pos: { x: 3, y: 2 }, path: [{ x: 3, y: 4 }],
          marchStart: { kind: 'arrival', allyId: 'ally', waypointId: 'A' } },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 9 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ speed: 1, timeLimit: 1.2 });
    for (const units of [setup.player.units, [...setup.player.units].reverse()]) {
      const result = runBattle({ ...setup, player: { units } }, cfg);
      expect(result.frames[21].units.find((unit) => unit.id === 'P:archer')?.y).toBe(2);
      expect(result.frames[22].units.find((unit) => unit.id === 'P:archer')?.y).toBeCloseTo(2.05);
    }
  });

  it('時刻や味方の到着が成立するステップの残り移動量を使わない', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'ally', type: 'cavalry', pos: { x: 7, y: 2 }, path: [{ x: 7, y: 2.03, id: 'A' }] },
        { id: 'timed', type: 'spear', pos: { x: 1, y: 2 },
          path: [{ x: 1, y: 2.02, next: { kind: 'time', seconds: 0.05 } }, { x: 1, y: 4 }] },
        { id: 'signalled', type: 'archer', pos: { x: 3, y: 2 },
          path: [{ x: 3, y: 2.02, next: { kind: 'arrival', allyId: 'ally', waypointId: 'A' } }, { x: 3, y: 4 }] },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 9 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ speed: 1, timeLimit: 0.2 });
    for (const units of [setup.player.units, [...setup.player.units].reverse()]) {
      const result = runBattle({ ...setup, player: { units } }, cfg);
      for (const id of ['P:timed', 'P:signalled']) {
        expect(result.frames[1].units.find((unit) => unit.id === id)?.y).toBeCloseTo(2.02);
        expect(result.frames[2].units.find((unit) => unit.id === id)?.y).toBeCloseTo(2.07);
      }
    }
  });

  it('味方にふさがれた頂点に待機や合図の設定がある間は飛ばさない', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'block', type: 'spear', pos: { x: 2, y: 3 }, reaction: 'hold' },
        { id: 'march', type: 'spear', pos: { x: 2, y: 1 }, reaction: 'hold',
          path: [{ x: 2, y: 3 }, { x: 2, y: 3.2 }, { x: 3, y: 4 }] },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 9 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, speed: 1, timeLimit: 5 });
    expect(runBattle(setup, cfg).frames.at(-1)?.units[1].y).toBeCloseTo(4);
    for (const condition of [{ wait: 5 }, { next: { kind: 'time', seconds: 10 } }] as const) {
      // 条件付きの点が飛ばされる並びの途中にある場合も待つ。
      setup.player.units[1].path[1] = { x: 2, y: 3.2, ...condition };
      expect(runBattle(setup, cfg).frames.at(-1)?.units[1].y).toBeLessThan(3);
    }
    setup.player.units[1].path[1] = { x: 2, y: 3.2, id: 'A' };
    const [support] = soloArmy([{
      id: 'support', type: 'spear', pos: { x: 7, y: 2 }, reaction: 'hold', path: [{ x: 7, y: 4 }],
      marchStart: { kind: 'arrival', allyId: 'march', waypointId: 'A' },
    }]).units;
    setup.player.units.push(support);
    expect(runBattle(setup, cfg).frames.at(-1)?.units[1].y).toBeLessThan(3);
    delete support.marchStart;
    expect(runBattle(setup, cfg).frames.at(-1)?.units[1].y).toBeCloseTo(4);
  });

  it('味方の到着を合図に出発し、自隊の頂点で待機してから次へ進む', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'horse', type: 'cavalry', pos: { x: 1, y: 2 }, path: [{ x: 1, y: 3, id: 'A' }] },
        {
          id: 'archer', type: 'archer', pos: { x: 3, y: 2 },
          marchStart: { kind: 'arrival', allyId: 'horse', waypointId: 'A' },
          path: [{ x: 3, y: 3, id: 'B', wait: 0.5 }, { x: 3, y: 4 }],
        },
        {
          id: 'support', type: 'spear', pos: { x: 7, y: 2 },
          path: [{ x: 7, y: 2.5, next: { kind: 'arrival', allyId: 'archer', waypointId: 'B' } }, { x: 7, y: 4 }],
        },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 9 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ speed: 1, timeLimit: 3 });
    const result = runBattle(setup, cfg);
    const at = (time: number, id: string) => result.frames[Math.round(time / cfg.dt)].units.find((u) => u.id === `P:${id}`)!;
    expect(at(0.95, 'archer')).toMatchObject({ y: 2, marchWait: { kind: 'arrival', allyId: 'P:horse', waypointId: 'A' } });
    expect(at(1, 'archer').y).toBe(2);
    expect(at(1.05, 'archer').y).toBeCloseTo(2.05);
    expect(at(1.95, 'support').marchWait).toMatchObject({ kind: 'arrival', waypointId: 'B' });
    expect(at(2.05, 'support').y).toBeCloseTo(2.55);
    expect(at(2.05, 'archer').marchWait?.kind).toBe('waypoint');
    expect(at(2.55, 'archer').y).toBeCloseTo(3.05);

    // 弓隊が先に到着済みでも、あとから到着した部隊は同じ合図で先へ進める。
    setup.player.units[2].marchStart = { kind: 'time', seconds: 2 };
    const late = runBattle(setup, cfg);
    expect(late.frames[51].units[2].y).toBeCloseTo(2.55);

    // 合図となる点を削除した場合も、指定の代替時刻までは待つ。
    setup.player.units[0].path = [{ x: 1, y: 3 }];
    setup.player.units[1].marchStart = { kind: 'arrival', allyId: 'horse', waypointId: 'A', fallback: 1.5 };
    const fallback = runBattle(setup, cfg);
    expect(fallback.frames[20].units[1]).toMatchObject({ y: 2, marchWait: { kind: 'arrival', fallbackRemaining: 0.5 } });
    expect(fallback.frames[30].units[1].y).toBe(2);
    expect(fallback.frames[31].units[1].y).toBeCloseTo(2.05);
  });

  it('指定秒から進み、指定した頂点に到着してから待つ', () => {
    const result = runBattle({
      player: soloArmy([{
        id: 'march', type: 'spear', pos: { x: 2, y: 2 },
        marchStart: { kind: 'time', seconds: 1 },
        path: [{ x: 2, y: 3, wait: 0.5 }, { x: 2, y: 5 }],
      }]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 9 }, reaction: 'hold' }]),
    }, makeConfig({ speed: 1, timeLimit: 3 }));
    const at = (time: number) => result.frames.find((f) => Math.abs(f.time - time) < 1e-6)!.units[0];
    expect(at(0)).toMatchObject({ y: 2, marchWait: { kind: 'departure', remaining: 1 } });
    expect(at(1).y).toBe(2);
    expect(at(1.05).y).toBeCloseTo(2.05);
    expect(at(2).marchWait).toEqual({ kind: 'waypoint', remaining: 0.5 });
    expect(at(2).y).toBeCloseTo(3);
    expect(at(2.5).y).toBeCloseTo(3);
    expect(at(2.55).y).toBeCloseTo(3.05);
    expect(result.marchEvents.map((event) => [event.kind, Math.round(event.time * 100), 'waypointIndex' in event && event.waypointIndex]))
      .toEqual([['wait', 0, 0], ['depart', 105, 0], ['arrive', 200, 0], ['wait', 200, 1], ['depart', 255, 1]]);
  });

  it('同じ観戦フレームで複数の頂点を通っても行動履歴を順に残す', () => {
    const result = runBattle({
      player: soloArmy([{
        id: 'march', type: 'spear', pos: { x: 2, y: 2 },
        path: [{ x: 2, y: 2.01 }, { x: 2, y: 2.02 }],
      }]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 9 } }]),
    }, makeConfig({ speed: 1, timeLimit: 0.05 }));
    expect(result.marchEvents).toEqual([
      { time: 0.05, unit: 'P:march', kind: 'depart', waypointIndex: 0 },
      { time: 0.05, unit: 'P:march', kind: 'arrive', waypointIndex: 0 },
      { time: 0.05, unit: 'P:march', kind: 'depart', waypointIndex: 1 },
      { time: 0.05, unit: 'P:march', kind: 'arrive', waypointIndex: 1 },
    ]);
  });

  it('フレームより短い到着後の待機と、それに続く開戦時刻待ちを別々に記録する', () => {
    const result = runBattle({
      player: soloArmy([{
        id: 'march', type: 'spear', pos: { x: 2, y: 2 },
        path: [{ x: 2, y: 2, wait: 0.01, next: { kind: 'time', seconds: 0.2 } }, { x: 2, y: 5 }],
      }]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 9 } }]),
    }, makeConfig({ speed: 1, timeLimit: 0.3 }));
    expect(result.marchEvents.filter((event) => event.kind === 'wait')).toEqual([
      { time: 0, unit: 'P:march', kind: 'wait', waypointIndex: 1, position: { x: 2, y: 2 },
        fixed: true, wait: { kind: 'waypoint', remaining: 0.01 } },
      { time: 0.05, unit: 'P:march', kind: 'wait', waypointIndex: 1, position: { x: 2, y: 2 },
        fixed: false, wait: { kind: 'waypoint', remaining: 0.2 - 0.05 } },
    ]);
  });

  it('後退後の待機は直前の頂点ではなく実際の座標で記録する', () => {
    // 索敵範囲の境目で見失い、経路へ戻るところを確かめるので、引く反応をやめる距離に余裕を持たせない（retreatReleaseMargin: 0）
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, speed: 1, reactionRadius: 1.5, deployDepth: 6, timeLimit: 2, retreatReleaseMargin: 0 });
    const result = runBattle({
      player: soloArmy([{
        id: 'march', type: 'spear', pos: { x: 3, y: 2 }, reaction: 'retreat',
        path: [{ x: 3, y: 2.2, next: { kind: 'time', seconds: 3 } }, { x: 3, y: 6 }],
      }]),
      enemy: soloArmy([{
        id: 'enemy', type: 'spear', pos: { x: 3, y: 4.5 }, reaction: 'hold', path: [{ x: 3, y: 2 }],
      }]),
    }, cfg);
    const waits = result.marchEvents.filter((event) => event.kind === 'wait').filter((event) => event.unit === 'P:march');
    expect(waits[0]?.position.y).toBeCloseTo(2.2);
    const retreatWait = waits.find((event) => event.position.y < 2.2 - 1e-6);
    expect(retreatWait).toBeDefined();
    const frame = result.frames[Math.round(retreatWait!.time / cfg.dt)];
    expect(frame.units[0].y).toBeCloseTo(retreatWait!.position.y);
  });

  it('索敵による経路の中断と同じ区間への再出発を記録する', () => {
    // 索敵範囲の境目で見失い、同じ区間へ再出発するところを確かめるので、引く反応をやめる距離に余裕を持たせない（retreatReleaseMargin: 0）
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, speed: 1, reactionRadius: 1.5, deployDepth: 6, timeLimit: 0.8, retreatReleaseMargin: 0 });
    const result = runBattle({
      player: soloArmy([{
        id: 'march', type: 'spear', pos: { x: 3, y: 3 },
        path: [{ x: 3, y: 5 }], reaction: 'retreat',
      }]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 3, y: 4.2 }, reaction: 'hold' }]),
    }, cfg);
    expect(result.marchEvents[0]).toEqual({
      time: 0, unit: 'P:march', kind: 'interrupt', reaction: 'retreat', target: 'E:enemy',
    });
    const departures = result.marchEvents.filter((event) => event.kind === 'depart');
    expect(departures.length).toBeGreaterThan(1);
    for (const event of departures) {
      expect(event).toMatchObject({ unit: 'P:march', waypointIndex: 0 });
      const step = Math.round(event.time / cfg.dt);
      expect(result.frames[step].units[0].y).toBeGreaterThan(result.frames[step - 1].units[0].y);
    }
  });

  it.each([0, 1, 2])('引く反応をやめる余裕の距離が %s マスなら、反応する距離にその距離を足したところで、初めて敵を見失う', (margin) => {
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, speed: 1, reactionRadius: 1.5, deployDepth: 6, timeLimit: 4, retreatReleaseMargin: margin });
    const result = runBattle({
      player: soloArmy([{ id: 'march', type: 'spear', pos: { x: 3, y: 4 }, path: [{ x: 3, y: 5 }], reaction: 'retreat' }]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 3, y: 5.2 }, reaction: 'hold' }]),
    }, cfg);
    const end = result.events.find((event) => event.kind === 'reactEnd' && event.unit === 'P:march');
    expect(end).toBeDefined();
    const frame = result.frames[Math.round(end!.time / cfg.dt)];
    const [march, enemy] = ['P:march', 'E:enemy'].map((id) => frame.units.find((u) => u.id === id)!);
    const release = cfg.reactionRadius + cfg.retreatReleaseMargin;
    const distance = Math.hypot(march.x - enemy.x, march.y - enemy.y);
    expect(distance).toBeGreaterThan(release);
    expect(distance).toBeLessThan(release + cfg.speed * cfg.dt + 1e-9);
  });

  it('引く反応をやめる余裕の距離は、全部隊で同じ 1 マス（前の個性「慎重さ」の既定の段階「ふつう」の値。#142）', () => {
    expect(makeConfig().retreatReleaseMargin).toBe(1);
  });

  it('引く部隊は、狙っている敵が索敵範囲＋余裕の距離より遠くなるまで引き続ける', () => {
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, speed: 1, reactionRadius: 1.5, deployDepth: 6, timeLimit: 3 });
    const result = runBattle({
      player: soloArmy([{ id: 'march', type: 'spear', pos: { x: 3, y: 3 }, path: [{ x: 3, y: 5 }], reaction: 'retreat' }]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 3, y: 4.2 }, reaction: 'hold' }]),
    }, cfg);
    const ends = result.events.filter((event) => event.kind === 'reactEnd' && event.unit === 'P:march');
    // 見失うのは 1 回だけで、そのときの敵との距離は索敵範囲＋余裕（2.5 マス）を超えている
    expect(ends).toHaveLength(1);
    const step = Math.round(ends[0].time / cfg.dt);
    const [march, enemy] = ['P:march', 'E:enemy'].map((id) => result.frames[step].units.find((u) => u.id === id)!);
    const distance = Math.hypot(march.x - enemy.x, march.y - enemy.y);
    expect(distance).toBeGreaterThan(cfg.reactionRadius + cfg.retreatReleaseMargin);
    expect(distance).toBeLessThan(cfg.reactionRadius + cfg.retreatReleaseMargin + cfg.speed * cfg.dt + 1e-9);
    // 索敵範囲の外へ出た後も、余裕の距離までは下がり続ける（その間に経路へ戻らない）
    const outside = result.frames.findIndex((frame) => {
      const [m, e] = ['P:march', 'E:enemy'].map((id) => frame.units.find((u) => u.id === id)!);
      return Math.hypot(m.x - e.x, m.y - e.y) > cfg.reactionRadius + 1e-9;
    });
    for (let i = outside + 1; i <= step; i++) expect(result.frames[i].units[0].y).toBeLessThan(result.frames[i - 1].units[0].y);
  });

  it('引く部隊は、索敵範囲の外の敵から引き続けて、索敵範囲の中の別の敵へ近づかない', () => {
    // 南の敵 A から引くと北の敵 B に近づく。A が索敵範囲の外へ出たら、範囲の中の B から引く（#77 のレビューの指摘）
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, speed: 1, reactionRadius: 1.5, deployDepth: 6, timeLimit: 4 });
    const result = runBattle({
      player: soloArmy([{ id: 'march', type: 'spear', pos: { x: 3, y: 5.5 }, reaction: 'retreat' }]),
      enemy: soloArmy([
        { id: 'A', type: 'spear', pos: { x: 3, y: 4.3 }, reaction: 'hold' },
        { id: 'B', type: 'spear', pos: { x: 3, y: 7.2 }, reaction: 'hold' },
      ]),
    }, cfg);
    expect(result.events.some((event) => event.kind === 'contact')).toBe(false);
    expect(result.events.some((event) => event.kind === 'reactStart' && event.unit === 'P:march' && event.target === 'E:B')).toBe(true);
  });

  it('引く部隊は、下がれなくなったら索敵範囲の外の敵を狙い続けず、経路へ戻る', () => {
    // 戦場の南端に沿って東へ進む部隊。北の敵から引こうとしても南端より先へは下がれない（#77 のレビューの指摘）
    const cfg = makeConfig({ speed: 1, reactionRadius: 1.5, deployDepth: 6, timeLimit: 30 });
    const result = runBattle({
      player: soloArmy([{
        id: 'R', type: 'spear', pos: { x: 2, y: 0.9 }, reaction: 'retreat',
        path: [{ x: 2, y: 0.4 }, { x: 9, y: 0.4 }], marchStart: { kind: 'time', seconds: 1.5 },
      }]),
      enemy: soloArmy([{ id: 'E', type: 'spear', pos: { x: 2, y: 4.5 }, path: [{ x: 2, y: 1.6 }], reaction: 'hold' }]),
    }, cfg);
    const last = result.frames.at(-1)!.units.find((u) => u.id === 'P:R')!;
    expect(last.x).toBeCloseTo(9, 6);
    expect(last.y).toBeCloseTo(0.4, 6);
  });

  it('指定した味方の最初の接敵で出発し、合図が来なければ待つ', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 3 }, path: [{ x: 5, y: 6 }] },
        { id: 'march', type: 'spear', pos: { x: 1, y: 2 }, path: [{ x: 1, y: 5 }], marchStart: { kind: 'contact', allyId: 'front' } },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 5, y: 6 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ speed: 1, deployDepth: 4, timeLimit: 3 });
    const result = runBattle(setup, cfg);
    const contact = result.events.find((e) => e.kind === 'contact')!;
    const march = (index: number) => result.frames[index].units.find((u) => u.id === 'P:march')!;
    const contactFrame = Math.round(contact.time / cfg.dt);
    expect(march(contactFrame - 1)).toMatchObject({ y: 2, marchWait: { kind: 'contact', allyId: 'P:front' } });
    expect(march(contactFrame).y).toBe(2);
    expect(march(contactFrame + 1).y).toBeGreaterThan(2);
    setup.player.units[0].path = [];
    expect(runBattle(setup, cfg).frames.at(-1)!.units[1]).toMatchObject({ y: 2, marchWait: { kind: 'contact' } });
  });

  it('出発待ちに狼煙で引いた部隊も、指定時刻から矢印に戻る', () => {
    const result = runBattle({
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 4 }, reaction: 'hold' },
        { id: 'march', type: 'spear', pos: { x: 3, y: 4 }, path: [{ x: 3, y: 7 }],
          reaction: 'retreat', marchStart: { kind: 'time', seconds: 1 } },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 5, y: 5 }, reaction: 'hold' }]),
    }, makeConfig({ moveTurnSpeed: INSTANT_TURN, deployDepth: 5, timeLimit: 1.5 }));
    const march = (frame: number) => result.frames[frame].units.find((u) => u.id === 'P:march')!;
    expect(march(20).x).toBeLessThan(3);
    expect(march(21).y).toBeGreaterThan(march(20).y);
    expect(result.events).toContainEqual(expect.objectContaining({
      kind: 'reactStart', unit: 'P:march', reaction: 'retreat', source: 'ripple',
    }));
  });
});

describe('補助的な確認', () => {
  it('包囲：1 部隊が 2 部隊と接敵すると 2 倍の速さで減る', () => {
    // 接触した状態から開始できるよう配置範囲の深さを広げた設定で確認。包囲の効き目だけを見るため、角度別ダメージは 1 倍にする（#167）
    const noAngle = { angleDamage: { side: 1, rear: 1 } };
    const cfg = makeConfig({ deployDepth: 5, damageMode: 'all', ...noAngle });
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 5 } }]),
      enemy: soloArmy([
        { id: 'b', type: 'spear', pos: { x: 4.5, y: 5 + Math.sqrt(3) / 2 } },
        { id: 'c', type: 'spear', pos: { x: 5.5, y: 5 + Math.sqrt(3) / 2 } },
      ]),
    };
    const all = runBattle(setup, cfg);
    expect(all.winner).toBe('enemy');
    const turnSteps = Math.ceil((Math.PI / 6) / (cfg.combatTurnSpeed * cfg.dt));
    const endTime = 5 + turnSteps * cfg.dt;
    expect(all.time).toBeCloseTo(endTime, 6);
    // 全員へ方式：a は b, c それぞれに 100/秒 → 5 秒で 500 ずつ
    expect(all.remaining.enemy).toBeCloseTo(1000, 0);

    // 分ける方式（既定。#211）：a が倒れるまでの時間は同じで、b, c それぞれに 50/秒 → 5 秒で 250 ずつ
    const split = runBattle(setup, makeConfig({ deployDepth: 5, ...noAngle }));
    expect(split.time).toBeCloseTo(endTime, 6);
    expect(split.remaining.enemy).toBeCloseTo(1500, 0);
    const strengths = split.frames.at(-1)!.units.map((unit) => unit.strength);
    expect(strengths[0]).toBeCloseTo(750, 0);
    expect(strengths[1]).toBeCloseTo(750, 0);

    const single = runBattle(setup, makeConfig({ deployDepth: 5, damageMode: 'single', ...noAngle }));
    expect(single.time).toBeCloseTo(endTime, 6);
    // 向きも単一攻撃の対象 b と一致する。
    expect(single.frames[turnSteps].units.find((u) => u.id === 'P:a')!.heading).toBeCloseTo(2 * Math.PI / 3, 6);
    // 1 部隊だけ方式：a は先に処理される b だけを攻撃 → b が 500、c が 1000
    expect(single.remaining.enemy).toBeCloseTo(1500, 0);
  });

  it('分ける方式（#211）：兵種の倍率は、等分したあとに相手ごとに掛かる', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 5 } }]),
      enemy: soloArmy([
        { id: 'b', type: 'cavalry', pos: { x: 4.5, y: 5 + Math.sqrt(3) / 2 } },
        { id: 'c', type: 'archer', pos: { x: 5.5, y: 5 + Math.sqrt(3) / 2 } },
      ]),
    };
    const lost = (damageMode: 'split' | 'all') => {
      const { frames } = runBattle(setup, makeConfig({ deployDepth: 5, damageMode, angleDamage: { side: 1, rear: 1 } }));
      return ['E:b', 'E:c'].map((id) => 1000 - frames.at(-1)!.units.find((unit) => unit.id === id)!.strength);
    };
    const [cavalry, archer] = lost('split');
    expect(cavalry / archer).toBeCloseTo(1.5 ** 2, 6);
    lost('all').forEach((value, i) => expect(value).toBeCloseTo([cavalry, archer][i] * 2, 6));
  });

  it('味方と敵それぞれの移動判定距離を下回らない', () => {
    const sim = new Simulation(tenVsTen(), makeConfig());
    while (!sim.finished) {
      sim.step();
      const us = sim.frames.at(-1)!.units;
      for (let i = 0; i < us.length; i++)
        for (let j = i + 1; j < us.length; j++) {
          const d = Math.hypot(us[i].x - us[j].x, us[i].y - us[j].y);
          const clearance = us[i].side === us[j].side ? sim.cfg.allyCollisionDistance : sim.cfg.unitDiameter;
          expect(d).toBeGreaterThanOrEqual(clearance - 1e-6);
        }
    }
  });

  it('味方が経由点を占めている間は0.6マス離れて待機する', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 2 } },
        { id: 'back', type: 'spear', pos: { x: 5, y: 1 }, path: [{ x: 5, y: 2 }] },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 8 } }]),
    };
    const result = runBattle(setup, makeConfig({ timeLimit: 1 }));
    const back = result.frames.at(-1)!.units.find((u) => u.id === 'P:back')!;
    expect(back.y).toBeCloseTo(1.4, 6);
    expect(back.engaged).toBe(false);
  });

  it('接敵後は旋回してから攻撃し、向きがそろった次のステップで兵数が減る', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 2.5 }, path: [{ x: 5, y: 3.5 }] }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 5.6, y: 3.8 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ reactionRadius: 1, deployDepth: 7, timeLimit: 1.5 });
    const result = runBattle(setup, cfg);
    const engagedIndex = result.frames.findIndex((frame) => frame.units[0].engaged);
    expect(engagedIndex).toBeGreaterThan(0);
    const [player, enemy] = result.frames[engagedIndex].units;
    expect(player.heading).toBeCloseTo(Math.PI / 2, 6);
    const heading = Math.atan2(enemy.y - player.y, enemy.x - player.x);
    const turnStep = cfg.combatTurnSpeed * cfg.dt;
    expect(result.frames[engagedIndex + 1].units[0].heading).toBeCloseTo(player.heading - turnStep, 6);
    const alignedIndex = engagedIndex + Math.ceil((player.heading - heading) / turnStep);
    for (const frame of result.frames.slice(engagedIndex, alignedIndex + 1)) {
      expect(frame.units.map((u) => u.strength)).toEqual([1000, 1000]);
    }
    const [alignedPlayer, alignedEnemy] = result.frames[alignedIndex].units;
    expect(alignedPlayer.heading).toBeCloseTo(heading, 6);
    expect(alignedEnemy.heading).toBeCloseTo(Math.atan2(player.y - enemy.y, player.x - enemy.x), 6);
    expect(result.frames[alignedIndex + 1].units.map((u) => u.strength)).toEqual([995, 995]);
  });

  describe('角度別ダメージ（#167）', () => {
    const cfg = makeConfig({ deployDepth: 5, timeLimit: 0.05 });
    const defender = (heading: number, side: 'player' | 'enemy' = 'enemy') => ({ pos: { x: 5, y: 5 }, heading, side });

    it('既定の倍率は、側面 115%・背面 130%', () => {
      expect(makeConfig().angleDamage).toEqual({ side: 1.15, rear: 1.3 });
    });

    it('受ける部隊の向きから 45° 以下は正面、135° 以上は背面、そのあいだは側面', () => {
      const at = (deg: number) => {
        const rad = (-90 + deg) * Math.PI / 180;
        return { x: 5 + Math.cos(rad), y: 5 + Math.sin(rad) };
      };
      // 下（-90°）を向いた部隊。攻撃する部隊が、向きから deg 度の位置にいる
      const m = (deg: number) => angleMultiplier(defender(-Math.PI / 2), at(deg), cfg);
      expect(m(0)).toBe(1);
      expect(m(45)).toBe(1);
      expect(m(-45)).toBe(1);
      expect(m(46)).toBe(1.15);
      expect(m(90)).toBe(1.15);
      expect(m(-134)).toBe(1.15);
      expect(m(135)).toBe(1.3);
      expect(m(180)).toBe(1.3);
      expect(m(-135)).toBe(1.3);
    });

    it('両軍で同じ位置関係なら同じ倍率（盤面を上下反転しても変わらない）', () => {
      const p = angleMultiplier(defender(Math.PI / 2, 'player'), { x: 5.3, y: 4 }, cfg);
      const e = angleMultiplier(defender(-Math.PI / 2, 'enemy'), { x: 5.3, y: 6 }, cfg);
      expect(p).toBe(e);
      expect(p).toBe(1.3);
    });

    it('倍率は、そのステップで回る前の向きで決まり、両軍を入れ替えて上下反転しても同じ減りになる（境目の近くでも。PR #169 のレビュー）', () => {
      for (const sign of [1, -1]) for (const deg of [44, 46, 47, 48, 90, 133, 134, 136, 137, 138]) {
        const th = deg * Math.PI / 180;
        // b は (5, 5) で、a のいる真下から左右（sign）に deg 度回った向きを向く（経路の向き）。a は (5, 4)
        const a: UnitSetup = { id: 'a', type: 'spear', pos: { x: 5, y: 4 }, path: [], reaction: 'hold' };
        const b: UnitSetup = { id: 'b', type: 'spear', pos: { x: 5, y: 5 }, path: [{ x: 5 + sign * 4 * Math.sin(th), y: 5 - 4 * Math.cos(th) }], reaction: 'hold' };
        const r1 = runBattle({ player: { units: [a] }, enemy: { units: [b] } }, cfg);
        const r2 = runBattle({ player: mirrorArmy({ units: [b] }), enemy: mirrorArmy({ units: [a] }) }, cfg);
        const s1 = r1.frames[1].units.find((u) => u.id === 'E:b')!.strength;
        const s2 = r2.frames[1].units.find((u) => u.id === 'P:b')!.strength;
        expect(s2).toBe(s1);
        const rate = deg <= 45 ? 1 : deg >= 135 ? 1.3 : 1.15;
        expect(s1).toBeCloseTo(1000 - 100 * rate * cfg.dt, 6);
      }
    });

    it.each([
      ['正面', [] as { x: number; y: number }[], 1],
      ['側面', [{ x: 9, y: 5 }], 1.15],
      ['背面', [{ x: 5, y: 9 }], 1.3],
    ])('%sから当たると、兵種の倍率が 1 のとき、毎秒 100 × %s で減る', (_label, path, rate) => {
      // a は上を向いて (5, 4) にいる。b は (5, 5) で、経路の向き（なければ下）を向いている
      const r = runBattle({
        player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 4 }, reaction: 'hold' }]),
        enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 5, y: 5 }, path, reaction: 'hold' }]),
      }, cfg);
      const b = r.frames[1].units.find((u) => u.id === 'E:b')!;
      expect(b.strength).toBeCloseTo(1000 - 100 * Number(rate) * cfg.dt, 6);
    });
  });

  it('90度の旋回は1マスの移動と同じ時間を使い、旋回中の部隊は攻撃できない', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 3 }, path: [{ x: 6, y: 3 }] }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 6, y: 3 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ deployDepth: 7, timeLimit: 1.3 });
    const result = runBattle(setup, cfg);
    const turnSteps = Math.round(1 / (cfg.speed * cfg.dt));
    // b は下（敵陣側から見て正面）を向いていて、a は b の真横から当たるので、側面の 115%（毎秒 115）で減る（#167）
    expect(result.frames[1].units[0].strength).toBe(1000);
    expect(result.frames[1].units[1].strength).toBeCloseTo(1000 - 100 * 1.15 * cfg.dt, 6);
    expect(Math.cos(result.frames[turnSteps - 1].units[1].heading)).toBeGreaterThan(-1);
    expect(result.frames[turnSteps].time).toBeCloseTo(1 / cfg.speed, 6);
    expect(Math.cos(result.frames[turnSteps].units[1].heading)).toBeCloseTo(-1, 6);
    expect(result.frames[turnSteps].units[0].strength).toBe(1000);
    expect(result.frames[turnSteps + 1].units[0].strength).toBe(995);
    expect(makeConfig({ speed: cfg.speed / 2 }).combatTurnSpeed).toBeCloseTo(cfg.combatTurnSpeed / 2, 6);
  });

  it.each([[1.2, true], [1.19, false]])('味方の中心間が %s マスなら中央を通れるか %s', (width, passes) => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'left', type: 'spear', pos: { x: 5 - width / 2, y: 2 } },
        { id: 'right', type: 'spear', pos: { x: 5 + width / 2, y: 2 } },
        { id: 'moving', type: 'spear', pos: { x: 5, y: 1 }, path: [{ x: 5, y: 3 }] },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 8 } }]),
    };
    const result = runBattle(setup, makeConfig({ timeLimit: 3 }));
    expect(result.frames.at(-1)!.units.find((u) => u.id === 'P:moving')!.y > 2).toBe(passes);
  });

  it('敵を見つけて引く部隊は、その場で真後ろまで回ってから下がる', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 3, y: 3 }, reaction: 'hold' }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 3, y: 5.5 }, path: [{ x: 3, y: 0 }], reaction: 'retreat' }]),
    };
    const cfg = makeConfig({ deployDepth: 5, timeLimit: 6 });
    const trace = runBattle(setup, cfg).frames.map((frame) => frame.units.find((u) => u.id === 'E:b')!);
    const moved = (i: number) => Math.hypot(trace[i].x - trace[i - 1].x, trace[i].y - trace[i - 1].y) > 1e-9;
    // 下りていた部隊が止まり、最後の 1 ステップ分を除いて 180 度を回り終えるまで動かない
    const stop = trace.findIndex((_, i) => i > 0 && !moved(i));
    const resume = trace.findIndex((_, i) => i > stop && moved(i));
    const maxTurn = cfg.moveTurnSpeed * cfg.dt;
    expect(resume - stop).toBe(Math.round(Math.PI / maxTurn) - 1);
    for (let i = stop; i < resume; i++) {
      const turned = trace[i].heading - trace[i - 1].heading;
      expect(Math.abs(Math.atan2(Math.sin(turned), Math.cos(turned)))).toBeCloseTo(maxTurn, 9);
    }
    // 回り終えたら上へ（敵から離れる向きに）下がる
    expect(trace[resume].y).toBeGreaterThan(trace[resume - 1].y);
    expect(Math.sin(trace[resume].heading)).toBeCloseTo(1, 9);
  });

  it('プリセットどうしの対戦で、移動の向きが 1 ステップに大きく変わらない', () => {
    // 回り込みに入るステップでは、2 本の区間で合わせて上限の約 2 倍まで曲がる（docs/decisions/0004）。
    // 回り込みの途中に道が空いて、行き先へ一度に向き直る（上限の数十倍）ようなことは起きない。
    const cfg = makeConfig();
    const maxTurn = cfg.moveTurnSpeed * cfg.dt;
    let worst = 0;
    for (const a of PRESETS) {
      for (const b of PRESETS) {
        const { frames } = runBattle({ player: mirrorArmy(a.army), enemy: b.army }, cfg, COMMANDERS);
        for (let i = 1; i < frames.length; i++) {
          const before = new Map(frames[i - 1].units.map((u) => [u.id, u]));
          for (const u of frames[i].units) {
            const prev = before.get(u.id);
            // 接敵中の旋回は combatTurnSpeed で別に決まる
            if (!prev || u.engaged || prev.engaged) continue;
            const turned = u.heading - prev.heading;
            worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(turned), Math.cos(turned))) / maxTurn);
          }
        }
      }
    }
    expect(worst).toBeLessThan(2.1);
  }, 60_000);

  it('直進が味方にふさがれている部隊は、行き先の向きへ回らずに、今の向きに近い側から回り込む', () => {
    // 東へ進んで経由点に着くと、行き先は北。経由点では北の味方に接していて、北へは進めない。
    // 北へ 90 度回ってから回り込む向き（東か西）へ回り直すと、その場で 180 度以上回ることになる（#75）。
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5.05, y: 1.6 } },
        { id: 'back', type: 'spear', pos: { x: 4, y: 1 }, path: [{ x: 5.05, y: 1 }, { x: 5.05, y: 3 }] },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 8 } }]),
    };
    const cfg = makeConfig({ timeLimit: 8 });
    const trace = runBattle(setup, cfg).frames.map((frame) => frame.units.find((u) => u.id === 'P:back')!);
    // 経由点に着いてから数える
    const start = trace.findIndex((u) => u.x >= 5.05 - 1e-9);
    expect(start).toBeGreaterThan(0);
    let turned = 0;
    let i = start + 1;
    for (; i < trace.length && trace[i].y < 1.6; i++) {
      const d = trace[i].heading - trace[i - 1].heading;
      turned += Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
    }
    // 味方の横まで進んでいる
    expect(i).toBeLessThan(trace.length);
    // 東から味方の周りを北へ回るだけなので、向きの変化は合わせて 90 度ほどに収まる
    expect(turned).toBeLessThan((Math.PI / 2) * 1.2);
    // 味方の東側を回る
    expect(trace[i].x).toBeGreaterThan(5.05);
  });

  it('1 ステップで回り切れるゆるい曲がりでは止まらずに進む', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 1 }, path: [{ x: 5, y: 2 }, { x: 5.05, y: 3 }] }]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 8 } }]),
    };
    const cfg = makeConfig({ timeLimit: 2.5 });
    // 曲がる角度（約 2.9 度）は 1 ステップで回れる角度（3.6 度）より小さい
    expect(Math.atan2(0.05, 1)).toBeLessThan(cfg.moveTurnSpeed * cfg.dt);
    const trace = runBattle(setup, cfg).frames.map((frame) => frame.units.find((u) => u.id === 'P:a')!);
    for (let i = 1; i < trace.length; i++) {
      expect(Math.hypot(trace[i].x - trace[i - 1].x, trace[i].y - trace[i - 1].y)).toBeCloseTo(cfg.speed * cfg.dt, 9);
    }
  });

  it('凸の向きに使う値は最初の経由点と実際の移動方向を表す', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'a', type: 'spear', pos: { x: 4, y: 1 }, path: [{ x: 4, y: 1 }, { x: 5, y: 1 }, { x: 5, y: 2 }] },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 8 } }]),
    };
    const result = runBattle(setup, makeConfig({ moveTurnSpeed: INSTANT_TURN, timeLimit: 2.1 }));
    expect(result.frames[0].units[0].heading).toBeCloseTo(0, 6);
    expect(result.frames.at(-1)!.units[0].heading).toBeCloseTo(Math.PI / 2, 6);
  });

  it('味方が占める中間点を回り込み、残りの経由点を順にたどる', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 2 } },
        { id: 'back', type: 'spear', pos: { x: 5, y: 1 }, path: [{ x: 5, y: 1.3 }, { x: 5, y: 1.6 }, { x: 5, y: 1.9 }, { x: 5, y: 2.2 }, { x: 5, y: 2.5 }, { x: 5, y: 3 }, { x: 7, y: 3 }] },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 8 } }]),
    };
    // 回り込む向きと、経由点の角で向きを変える間を含めて、10 秒あれば終点に着く
    const cfg = makeConfig({ timeLimit: 10 });
    const result = runBattle(setup, cfg);
    const trace = result.frames.map((frame) => frame.units.find((u) => u.id === 'P:back')!);
    expect(trace.some((u) => Math.abs(u.x - 5) > 0.1 && u.y < 2)).toBe(true);
    expect(trace.some((u) => Math.hypot(u.x - 5, u.y - 3) < cfg.speed * cfg.dt)).toBe(true);
    expect(trace.at(-1)).toMatchObject({ x: 7, y: 3 });
    for (let i = 1; i < trace.length; i++) {
      const u = trace[i];
      expect(Math.hypot(u.x - 5, u.y - 2)).toBeGreaterThanOrEqual(cfg.allyCollisionDistance - 1e-6);
      expect(Math.hypot(u.x - trace[i - 1].x, u.y - trace[i - 1].y)).toBeLessThanOrEqual(cfg.speed * cfg.dt + 1e-6);
    }
  });

  it('味方の移動判定の接線上に引いた矢印を最後までたどれる', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 0, y: 2 } },
        { id: 'back', type: 'spear', pos: { x: 0, y: 1 }, path: [{ x: 1.5, y: 3 }] },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9, y: 8 } }]),
    };
    const result = runBattle(setup, makeConfig({ timeLimit: 4 }));
    expect(result.frames.at(-1)!.units.find((u) => u.id === 'P:back')).toMatchObject({ x: 1.5, y: 3 });
  });

  it('右の弓隊が交戦中の味方の円周に沿って進み、同じ槍隊に接敵する', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'left', type: 'archer', pos: { x: 5, y: 2 } },
        { id: 'right', type: 'archer', pos: { x: 6, y: 2 } },
      ]),
      enemy: soloArmy([
        { id: 'spear', type: 'spear', pos: { x: 5.2, y: 2 + Math.sqrt(0.96) }, reaction: 'hold' },
      ]),
    };
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, reactionRadius: 3, allyCollisionDistance: 1, deployDepth: 8, timeLimit: 1 });
    const result = runBattle(setup, cfg);
    const firstMove = result.frames[1].units.find((u) => u.id === 'P:right')!;
    expect(firstMove.y).toBeGreaterThan(2);
    expect(Math.hypot(firstMove.x - 5, firstMove.y - 2)).toBeCloseTo(cfg.unitDiameter, 6);
    expect(result.events).toContainEqual(expect.objectContaining({ kind: 'contact', a: 'P:right', b: 'E:spear' }));

    const right = result.frames.map((frame) => frame.units.find((u) => u.id === 'P:right')!);
    for (let i = 1; i < right.length; i++) {
      expect(Math.hypot(right[i].x - right[i - 1].x, right[i].y - right[i - 1].y))
        .toBeLessThanOrEqual(cfg.speed * cfg.dt + 1e-6);
      expect(Math.hypot(right[i].x - 5, right[i].y - 2)).toBeGreaterThanOrEqual(cfg.unitDiameter - 1e-6);
    }
  });

  it('回り込みたい側が戦場の端でふさがれていれば反対側へ動く', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 9.8, y: 2 } },
        { id: 'back', type: 'spear', pos: { x: 10, y: 2 - Math.sqrt(0.96) } },
      ]),
      enemy: soloArmy([{ id: 'enemy', type: 'spear', pos: { x: 9.8, y: 3 }, reaction: 'hold' }]),
    };
    const result = runBattle(setup, makeConfig({ moveTurnSpeed: INSTANT_TURN, reactionRadius: 3, deployDepth: 7, timeLimit: 3 }));
    const back = result.frames[1].units.find((u) => u.id === 'P:back')!;
    expect(back.x).toBeLessThan(10);
    expect(result.events).toContainEqual(expect.objectContaining({ kind: 'contact', a: 'P:back', b: 'E:enemy' }));
  });

  it('部隊が個別に索敵し、隣の部隊が交戦中でも自分の目標に向かう', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'a', type: 'spear', pos: { x: 3, y: 3 } },
        { id: 'b', type: 'spear', pos: { x: 6, y: 2 } },
      ]),
      enemy: soloArmy([
        { id: 'x', type: 'spear', pos: { x: 3, y: 4 }, reaction: 'hold' },
        { id: 'y', type: 'spear', pos: { x: 6, y: 4 }, reaction: 'hold' },
      ]),
    };
    const cfg = makeConfig({ reactionRadius: 3, deployDepth: 6, timeLimit: 2 });
    const result = runBattle(setup, cfg);
    expect(result.events).toContainEqual({ kind: 'contact', time: 0, a: 'P:a', b: 'E:x' });
    expect(result.events).toContainEqual({ kind: 'contact', time: 1 / cfg.speed, a: 'P:b', b: 'E:y' });
  });

  it('経由点で敵を発見して後退したら次の経由点へ向かう', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'a', type: 'spear', pos: { x: 5, y: 3 }, path: [{ x: 5, y: 4 }, { x: 5, y: 0 }], reaction: 'retreat' },
      ]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 5, y: 7 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ moveTurnSpeed: INSTANT_TURN, reactionRadius: 3, timeLimit: 3 });
    const result = runBattle(setup, cfg);
    expect(result.events.filter((event) => event.kind === 'reactStart' && event.unit === 'P:a')).toHaveLength(1);
    // y=4 まで1マス進み、残り時間は自陣側へ移動する。
    expect(result.frames.at(-1)!.units.find((u) => u.id === 'P:a')!.y).toBeCloseTo(5 - cfg.timeLimit * cfg.speed, 6);
  });

  it('直線ルートに経由点を追加しても本陣への到達時間は変わらない', () => {
    const setup: BattleSetup = {
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 3 }, path: [{ x: 5, y: 10 }] }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 0, y: 10 }, reaction: 'hold' }]),
    };
    const direct = runBattle(setup, makeConfig());
    setup.player.units[0].path.unshift(...Array.from({ length: 18 }, (_, i) => ({ x: 5, y: 3 + (i + 1) * 0.325 })));
    const withWaypoints = runBattle(setup, makeConfig());
    expect(withWaypoints.reason).toBe('goal');
    expect(withWaypoints.time).toBe(direct.time);
  });

  it('同じステップに続きの経路があっても本陣到達を記録する', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'a', type: 'spear', pos: { x: 5, y: 2.99 }, path: [{ x: 5, y: 9.005 }, { x: 5, y: 8 }] },
      ]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 0, y: 10 }, reaction: 'hold' }]),
    };
    const result = runBattle(setup, makeConfig({ timeLimit: 10 }));
    expect(result.reason).toBe('goal');
    expect(result.winner).toBe('player');
  });

  it('折り返す前の経由点から見えた敵にも反応する', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'a', type: 'spear', pos: { x: 5, y: 3 }, path: [{ x: 5, y: 4.031 }, { x: 5, y: 0 }], reaction: 'retreat' },
      ]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 5, y: 7.03 }, reaction: 'hold' }]),
    };
    const result = runBattle(setup, makeConfig({ reactionRadius: 3, timeLimit: 3 }));
    expect(result.events).toContainEqual(expect.objectContaining({ kind: 'reactStart', unit: 'P:a', target: 'E:b' }));
  });

  it('先行部隊が経由点を越えたら後続部隊も残りの移動量を使う', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'front', type: 'spear', pos: { x: 5, y: 3 }, path: [{ x: 5, y: 3.02 }, { x: 5, y: 10 }] },
        { id: 'back', type: 'spear', pos: { x: 5, y: 2 }, path: [{ x: 5, y: 10 }] },
      ]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 0, y: 10 }, reaction: 'hold' }]),
    };
    const cfg = makeConfig({ allyCollisionDistance: 1, timeLimit: 0.05 });
    const result = runBattle(setup, cfg);
    const last = result.frames.at(-1)!.units;
    const step = cfg.speed * cfg.dt;
    expect(last.find((u) => u.id === 'P:front')!.y).toBeCloseTo(3 + step, 6);
    expect(last.find((u) => u.id === 'P:back')!.y).toBeCloseTo(2 + step, 6);
  });

  it('部隊がそれぞれの経由点と索敵時の反応に従う', () => {
    const setup: BattleSetup = {
      player: soloArmy([
        { id: 'a', type: 'spear', pos: { x: 3, y: 1 }, path: [{ x: 3, y: 2 }, { x: 4, y: 2 }] },
        { id: 'b', type: 'spear', pos: { x: 7, y: 3 }, path: [{ x: 7, y: 5 }], reaction: 'hold' },
      ]),
      enemy: soloArmy([{ id: 'z', type: 'spear', pos: { x: 7, y: 5 }, reaction: 'hold' }]),
    };
    const result = runBattle(setup, makeConfig({ moveTurnSpeed: INSTANT_TURN, reactionRadius: 3, deployDepth: 5, timeLimit: 3 }));
    const last = result.frames.at(-1)!.units;
    const a = last.find((u) => u.id === 'P:a')!;
    expect(a.x).toBeCloseTo(4, 6);
    expect(a.y).toBeCloseTo(2, 6);
    expect(last.find((u) => u.id === 'P:b')).toMatchObject({ x: 7, y: 3 });
  });
});

function tenVsTen(): BattleSetup {
  const types: UnitType[] = ['spear', 'spear', 'spear', 'spear', 'cavalry', 'cavalry', 'cavalry', 'archer', 'archer', 'archer'];
  const mk = (side: 'p' | 'e') => {
    const y0 = side === 'p' ? 1 : 9;
    const y1 = side === 'p' ? 2.5 : 7.5;
    const goalY = side === 'p' ? 10 : 0;
    return soloArmy(types.map((type, i) => {
      const column = i % 5;
      const x = 1 + column * 2;
      return {
        id: `${side}${i}`,
        type,
        pos: { x, y: i < 5 ? y1 : y0 },
        path: [{ x, y: goalY }],
        reaction: column < 2 ? 'advance' : column === 2 ? 'hold' : 'retreat',
      };
    }));
  };
  return { player: mk('p'), enemy: mk('e') };
}

/**
 * 上下反転した対戦で、両軍の状態が丸めまで含めて正確に対称かを毎ステップ確かめ、最後まで進める。
 * シミュレーション内の座標は盤面の中心が原点なので、上下反転は y と向きの符号の反転になる。
 */
function runMirrored(enemy: ArmySetup, cfg = makeConfig()) {
  const sim = new Simulation({ player: mirrorArmy(enemy, cfg.fieldSize), enemy }, cfg, COMMANDERS);
  const pairs = sim.units
    .filter((u) => u.side === 'player')
    .map((p) => [p, sim.units.find((u) => u.side === 'enemy' && u.id.slice(2) === p.id.slice(2))!] as const);
  let mismatch: string | undefined;
  while (!sim.finished && !mismatch) {
    sim.step();
    for (const [p, e] of pairs) {
      const same = p.pos.x === e.pos.x && p.pos.y === -e.pos.y && p.heading === -e.heading &&
        p.strength === e.strength && p.alive === e.alive;
      if (!same) {
        mismatch = `${p.id.slice(2)} が ${sim.time.toFixed(2)} 秒で対称でない`;
        break;
      }
    }
  }
  return { sim, mismatch };
}

/** 決まった種から作る乱数（0 以上 1 未満） */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
}

/**
 * ランダムな 10 部隊（敵側）。座標は 1/64 刻みにする。
 * 1/64 刻みの値は、上下反転した値（10 - y）も浮動小数点で正確に表せるので、入力が正確な鏡像になる。
 */
function randomArmy(random: () => number): ArmySetup {
  const types = ['spear', 'cavalry', 'archer'] as const;
  const reactions = ['advance', 'hold', 'retreat', 'pass'] as const;
  const commanders = [undefined, ...Object.keys(COMMANDERS)];
  const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  const cells = new Set<number>();
  const units: UnitSetup[] = [];
  while (units.length < 10) {
    const column = Math.floor(random() * 9);
    const row = Math.floor(random() * 3);
    if (cells.has(column * 3 + row)) continue;
    cells.add(column * 3 + row);
    const path = Array.from({ length: Math.floor(random() * 3) }, () => ({
      x: Math.round(random() * 640) / 64,
      y: Math.round(random() * 640) / 64,
    }));
    const commanderId = pick(commanders);
    // 個性も選ぶ（指定しない場合を含む）。個性があっても両軍が対称に動くことを確かめるため
    const traits = Object.fromEntries(TRAIT_IDS.flatMap((id) => {
      const level = pick([undefined, ...traitLevels(id)]);
      return level === undefined ? [] : [[id, level]];
    }));
    units.push({
      id: `u${units.length}`,
      type: pick(types),
      pos: { x: (38 + column * 70 + Math.round(random() * 6)) / 64, y: 7 + (4 + row * 68) / 64 },
      path: [...path, { x: 5, y: 0 }],
      reaction: pick(reactions),
      ...(commanderId && { commanderId }),
      ...(Object.keys(traits).length > 0 && { traits }),
    });
  }
  return { units };
}

describe('反応「通り抜ける」', () => {
  // (5, 2) から、経路 path を進む部隊。敵は配置できる範囲（y ≥ 7）に置く
  const run = (enemy: Partial<UnitSetup> & { pos: { x: number; y: number } }, path = [{ x: 5, y: 10 }], timeLimit = 15) => runBattle({
    player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 2 }, path, reaction: 'pass' }]),
    enemy: soloArmy([{ id: 'e', type: 'spear', reaction: 'hold', ...enemy }]),
  }, makeConfig({ timeLimit }));
  const reactions = (r: ReturnType<typeof run>) => r.events.filter((ev) => (ev.kind === 'reactStart' && ev.unit === 'P:a') || ev.kind === 'contact');

  it('経路の横の敵（そのまま進んでも接触しない敵）には、索敵範囲に入っても向かわず、経路を進む', () => {
    // 経路から 1.3 マス横：索敵範囲（1.5）には入るが、部隊の直径（1）より離れている
    const r = run({ pos: { x: 6.3, y: 8 } });
    expect(reactions(r)).toEqual([]);
    expect(r).toMatchObject({ winner: 'player', reason: 'goal' });
  });

  it('後ろの敵には向かわない', () => {
    // (5, 8) まで上がってから左へ曲がる。曲がったあと、(6.2, 7.2) の敵は索敵範囲の中で、後ろになる
    const r = run({ pos: { x: 6.2, y: 7.2 } }, [{ x: 5, y: 8 }, { x: 2, y: 8 }]);
    expect(reactions(r)).toEqual([]);
    expect(r.frames.at(-1)!.units.find((u) => u.id === 'P:a')).toMatchObject({ x: 2, y: 8 });
  });

  it('経路をふさぐ敵には反応し、経路を進んで接触して戦う', () => {
    const r = run({ pos: { x: 5.6, y: 8 } });
    expect(r.events.find((ev) => ev.kind === 'reactStart' && ev.unit === 'P:a')).toMatchObject({ target: 'E:e', reaction: 'pass' });
    expect(r.events.some((ev) => ev.kind === 'contact')).toBe(true);
  });

  it('道をふさぐ敵を見つけても、追って経路からそれず、敵が経路から外れたら、反応をやめて進み続ける', () => {
    // 経路の上にいた敵が、4.5 秒から横へ離れていく（自分の経路を進み続ける敵）。接触する前に経路から外れる
    const r = run({ pos: { x: 5, y: 7.5 }, path: [{ x: 9.5, y: 7.5 }], marchStart: { kind: 'time', seconds: 4.5 }, reaction: 'pass' });
    const changes = r.events.flatMap((ev) => (ev.kind === 'reactStart' && ev.unit === 'P:a' ? ['start'] : ev.kind === 'reactEnd' && ev.unit === 'P:a' ? [`end:${ev.why}`] : []));
    expect(changes).toEqual(['start', 'end:lost']);
    expect(r.events.some((ev) => ev.kind === 'contact')).toBe(false);
    expect(r).toMatchObject({ winner: 'player', reason: 'goal' });
  });
});

describe('上下を反転した対戦の対称性', () => {
  it.each([3, 2.92])('正面から近づく 2 部隊は、どちらが先に動くステップでも同じ距離ずつ進んで接敵する（プレイヤーの y=%s）', (y) => {
    const sim = new Simulation({
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y }, path: [{ x: 5, y: 10 }] }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 5, y: 7 }, path: [{ x: 5, y: 0 }] }]),
    }, makeConfig());
    while (!sim.events.some((ev) => ev.kind === 'contact')) sim.step();
    const [a, b] = sim.frames.at(-1)!.units;
    expect(a.y - y).toBeCloseTo(7 - b.y, 9);
    expect(b.y - a.y).toBeCloseTo(1, 9);
  });

  it('壁際まで下がって止まった敵にも、追う部隊が詰め切って接敵する', () => {
    // 引く部隊が向きを変える間に追いつかれないよう、移動の旋回は瞬時にして、壁際で詰め切る動きだけを確かめる
    const r = runBattle({
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 3, y: 3 }, path: [{ x: 3, y: 10 }] }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 3, y: 8.5 }, reaction: 'retreat' }]),
    }, makeConfig({ moveTurnSpeed: INSTANT_TURN }));
    expect(r.events.find((ev) => ev.kind === 'contact')?.time).toBeCloseTo(7.5, 6);
  });

  it('真横に進む部隊の向きも、上下反転した部隊と正確に符号違いになる', () => {
    // 西へ進むと y の差が 0 になり、atan2 の結果が π と -π のどちらにもなりうる
    const { mismatch } = runMirrored(soloArmy([{ id: 'a', type: 'spear', pos: { x: 6, y: 8 }, path: [{ x: 2, y: 8 }, { x: 5, y: 0 }] }]));
    expect(mismatch).toBeUndefined();
  });

  // 部隊に付ける個性と作戦（作戦を指定しなければ攻勢）
  type Assigned = Pick<UnitSetup, 'traits' | 'operation'>;
  const DEFENSE: Assigned = { operation: 'defense' };
  const RESCUE: Assigned = { traits: { support: 'danger', sight: 'r5' } };
  const MIXED: Record<string, Assigned> = { c1: RESCUE, c2: RESCUE, c3: DEFENSE, a2: DEFENSE, a3: DEFENSE, a1: { traits: { support: 'efficient' } }, s1: { traits: { support: 'near' } } };
  // null はプリセットの個性・作戦のまま動かす
  const assignments: [string, ((id: string) => Assigned) | null][] = [
    ['プリセットどおり', null],
    ['全員 個性なし', () => ({})],
    ['全員 一番危険（索敵 超遠距離）', () => RESCUE],
    ['全員 守勢', () => DEFENSE],
    ['混成', (id) => MIXED[id] ?? {}],
  ];
  const cases = ['standard', 'dango', 'spread'].flatMap((preset) =>
    assignments.map(([name, assign]) => [`${preset}・${name}`, preset, assign] as const));
  it.each(cases)('%s のミラー対戦は、両軍が丸めまで含めて上下対称に動き、引き分けになる', (_, preset, assign) => {
    const army = getPreset(preset).army;
    const withPlan = (u: (typeof army.units)[number]) => {
      const { traits, operation } = assign!(u.id);
      return { ...u, traits, operation };
    };
    const enemy = assign ? { units: army.units.map(withPlan) } : army;
    const { sim, mismatch } = runMirrored(enemy);
    expect(mismatch).toBeUndefined();
    expect(sim.result!.winner).toBe('draw');
  });

  it.each(traitLevels('sight'))(
    '全部隊が攻勢の部隊（索敵：%s）のミラー対戦も、両軍が丸めまで含めて上下対称に動く（道をふさぐ敵を避ける回り道は、索敵で変わる）',
    (sight) => {
      const preset = getPreset('standard').army;
      // 本陣の前の部隊（守勢）も含めて、全部隊を攻勢にする（前の、全部隊が避ける部隊の場面は、戦い方の削除でなくした。#142）
      const army: ArmySetup = { units: preset.units.map((unit) => ({ ...unit, traits: { sight }, operation: undefined })) };
      const { mismatch } = runMirrored(army);
      expect(mismatch).toBeUndefined();
    },
  );

  it('ランダムな配置・兵種・経路・反応・武将・個性のミラー対戦も、両軍が丸めまで含めて上下対称に動く', () => {
    const random = seededRandom(62);
    for (let i = 0; i < 12; i++) {
      const { sim, mismatch } = runMirrored(randomArmy(random), makeConfig({ damageMode: (['split', 'all', 'single'] as const)[i % 3] }));
      expect(mismatch, `${i} 件目`).toBeUndefined();
      expect(sim.result!.winner, `${i} 件目`).toBe('draw');
    }
  }, 20_000);
});

describe('兵種の相性', () => {
  const types: UnitType[] = ['spear', 'cavalry', 'archer'];

  it('三すくみ：槍は騎馬に、騎馬は弓に、弓は槍に有利で、逆は不利、同じ兵種はどちらでもない', () => {
    expect(BEATS).toEqual({ spear: 'cavalry', cavalry: 'archer', archer: 'spear' });
    for (const a of types) {
      for (const b of types) {
        expect(matchup(a, b)).toBe(a === b ? 0 : BEATS[a] === b ? 1 : -1);
        expect(matchup(b, a)).toBe(-matchup(a, b) || 0);
      }
    }
  });

  it('戦闘の減りの倍率は、相性が有利なら倍率、不利ならその逆数、どちらでもなければ 1', () => {
    const cfg = makeConfig();
    expect(matchupMultiplier('spear', 'cavalry', cfg)).toBe(cfg.advantageMultiplier);
    expect(matchupMultiplier('cavalry', 'spear', cfg)).toBe(1 / cfg.advantageMultiplier);
    expect(matchupMultiplier('archer', 'archer', cfg)).toBe(1);
  });
});

describe('後退（#163）：向きを変えずに、敵の方を向いたまま下がる', () => {
  /** いつも同じ指示を出す武将 */
  const fixed = (intent: OrderIntent, path: { x: number; y: number }[], reaction: Reaction = 'pass'): Commander => ({
    id: 'fixed', name: '固定', description: '決まった指示だけを出す', decide: () => ({ intent, path, reaction }),
  });
  const backstep = (point: { x: number; y: number }, face = 'E:b', reaction: Reaction = 'pass') => fixed({ kind: 'backstep', point, face }, [point], reaction);
  const self = (r: ReturnType<typeof runBattle>, i: number) => r.frames[i].units.find((u) => u.id === 'P:a')!;
  /** 見る部隊 (5, 4) と、正面 (5, 7.5) から自軍の本陣へまっすぐ向かってくる敵（武将なし。反応する距離に入ったら追う） */
  const chased = (commander: Commander, cfg = makeConfig({ timeLimit: 12, deployDepth: 6 })) => runBattle({
    player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 4 }, commanderId: commander.id }]),
    enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 5, y: 7.5 }, path: [{ x: 5, y: 0 }] }]),
  }, cfg, { [commander.id]: commander });

  it('後退の速さは、全部隊で同じ、移動速度の 0.7 倍（#166）', () => {
    expect(makeConfig().backstepSpeedRatio).toBe(0.7);
  });

  it('下がっている最中でも、追ってくる敵は追いつける（後退の速さを 0.5 倍に固定。#163 の追いつく処理を確かめる。PR #168 のレビュー）', () => {
    const cfg = makeConfig({ timeLimit: 12, deployDepth: 6, backstepSpeedRatio: 0.5 });
    const r = chased(backstep({ x: 5, y: 0.5 }), cfg);
    const contact = r.events.find((e) => e.kind === 'contact')!;
    // 接敵までの余裕は 3.5 − 1 = 2.5 マス。間が毎秒 0.8 − 0.4 = 0.4 マス詰まるので、6.25 秒で接敵し、その間に 2.5 マス下がる（下がる先の y = 0.5 には着かない）
    expect(contact.time).toBeCloseTo(6.25, 1);
    const at = Math.round(contact.time / cfg.dt);
    expect(self(r, at).y).toBeCloseTo(1.5, 1);
    for (let i = 1; i <= at; i++) {
      expect(self(r, i).heading).toBeCloseTo(Math.PI / 2, 6);
      expect(self(r, i - 1).y - self(r, i).y).toBeCloseTo(cfg.speed * cfg.backstepSpeedRatio * cfg.dt, 6);
    }
    const enemyAt = (i: number) => r.frames[i].units.find((u) => u.id === 'E:b')!.strength;
    expect(enemyAt(at + 2)).toBeLessThan(enemyAt(at));
  });

  it('向きを変えずに、毎秒 0.56 マスで下がり、正面を向いたまま接敵して、すぐ攻撃する', () => {
    const cfg = makeConfig({ timeLimit: 12, deployDepth: 6 });
    const r = chased(backstep({ x: 5, y: 0.5 }), cfg);
    const contact = r.events.find((e) => e.kind === 'contact')!;
    // (5, 4) から (5, 0.5) までの 3.5 マスを毎秒 0.56 マスで 6.25 秒かけて下がる。そのあいだに間は毎秒 0.8 − 0.56 = 0.24 マス詰まり、
    // 接敵までの余裕 3.5 − 1 = 2.5 マスのうち 1.5 マスが詰まる。残りの 1 マスを、止まったあと 1.25 秒で詰められて、7.5 秒で接敵する
    expect(contact.time).toBeCloseTo(7.5, 1);
    const arrived = Math.round(6.25 / cfg.dt);
    for (let i = 1; i <= arrived; i++) {
      expect(self(r, i).heading).toBeCloseTo(Math.PI / 2, 6);
      expect(self(r, i - 1).y - self(r, i).y).toBeCloseTo(cfg.speed * cfg.backstepSpeedRatio * cfg.dt, 6);
    }
    const at = Math.round(contact.time / cfg.dt);
    expect(self(r, at).y).toBeCloseTo(0.5, 6);
    expect(self(r, at).heading).toBeCloseTo(Math.PI / 2, 6);
    // 正面を向いているので、接敵した次のステップから敵の兵が減る
    const enemyAt = (i: number) => r.frames[i].units.find((u) => u.id === 'E:b')!.strength;
    expect(enemyAt(at + 2)).toBeLessThan(enemyAt(at));
  });

  it('比べると、地点へ動く指示（move）では、真後ろを向いてから下がるので、背を向けたまま接敵する', () => {
    const cfg = makeConfig({ timeLimit: 12, deployDepth: 6 });
    const r = chased(fixed({ kind: 'move', point: { x: 5, y: 0.5 } }, [{ x: 5, y: 0.5 }]), cfg);
    const contact = r.events.find((e) => e.kind === 'contact')!;
    const heading = self(r, Math.round(contact.time / cfg.dt)).heading;
    expect(Math.abs(Math.atan2(Math.sin(heading - Math.PI / 2), Math.cos(heading - Math.PI / 2)))).toBeGreaterThan(Math.PI / 2);
  });

  it('向く敵が横にいれば、下がりながら、移動の旋回の速さでその敵の方へ回る。下がり終えたら止まって、向いたまま', () => {
    const cfg = makeConfig({ timeLimit: 6, deployDepth: 6 });
    const commander = backstep({ x: 5, y: 3 });
    const r = runBattle({
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 4 }, commanderId: commander.id }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 8, y: 4 }, reaction: 'hold' }]),
    }, cfg, { [commander.id]: commander });
    // 1 ステップに回れる角度は、移動の旋回の速さ × dt。回っているあいだも、毎秒 0.56 マスで下がり続ける
    const turnStep = cfg.moveTurnSpeed * cfg.dt;
    expect(self(r, 2).heading).toBeCloseTo(Math.PI / 2 - turnStep, 6);
    expect(self(r, 2).y).toBeCloseTo(4 - 0.56 * 2 * cfg.dt, 6);
    // 下がり終えたら (5, 3) で止まり、敵 (8, 4) の方を向いている
    const last = self(r, r.frames.length - 1);
    expect(last.y).toBeCloseTo(3, 6);
    expect(last.x).toBeCloseTo(5, 6);
    expect(last.heading).toBeCloseTo(Math.atan2(1, 3), 3);
  });

  it('下がる途中は、反応する距離に敵が入っても、反応で追わない（反応が「進む」でも下がり続ける）', () => {
    const cfg = makeConfig({ timeLimit: 3, deployDepth: 6 });
    const commander = backstep({ x: 5, y: 2 }, 'E:b', 'advance');
    const r = runBattle({
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 4 }, commanderId: commander.id }]),
      // 反応する距離（1.5 マス）の中にいる、動かない敵
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 6.2, y: 4.5 }, reaction: 'hold' }]),
    }, cfg, { [commander.id]: commander });
    for (let i = 1; i < r.frames.length; i++) expect(self(r, i - 1).y - self(r, i).y).toBeCloseTo(cfg.speed * cfg.backstepSpeedRatio * cfg.dt, 6);
    expect(self(r, r.frames.length - 1).x).toBeCloseTo(5, 6);
  });

  it('下がり終えたあとは、反応がふつうに効く（反応が「引く」なら、反応する距離の中の敵から引いて動く。PR #164 のレビュー）', () => {
    const cfg = makeConfig({ timeLimit: 6, deployDepth: 6 });
    const commander = backstep({ x: 5, y: 3.5 }, 'E:b', 'retreat');
    const r = runBattle({
      player: soloArmy([{ id: 'a', type: 'spear', pos: { x: 5, y: 4 }, commanderId: commander.id }]),
      enemy: soloArmy([{ id: 'b', type: 'spear', pos: { x: 5.9, y: 4.5 }, reaction: 'hold' }]),
    }, cfg, { [commander.id]: commander });
    // 0.5 マスを毎秒 0.56 マスで、約 0.89 秒で下がり終える（1.25 秒の時点で確かめる）。そのあと、敵の方へ回り続けて止まることはなく、移動の向きへ回ってから、
    // 引く反応をやめる距離（反応する距離 + 余裕 = 2.5 マス）まで敵から離れる
    const done = self(r, Math.round(1.25 / cfg.dt) + 1);
    expect(Math.hypot(done.x - 5, done.y - 3.5)).toBeLessThan(1e-6);
    const last = self(r, r.frames.length - 1);
    expect(Math.hypot(last.x - 5.9, last.y - 4.5)).toBeGreaterThan(cfg.reactionRadius + cfg.retreatReleaseMargin - 1e-6);
  });
});

describe('役割（#199）', () => {
  it('保存した作戦と目標から役割を出す（指定がなければ正面）', () => {
    expect(roleOf(undefined, undefined)).toBe('frontal');
    expect(roleOf('offense', 'base')).toBe('frontal');
    expect(roleOf('offense', 'front')).toBe('frontal');
    expect(roleOf('offense', 'slip')).toBe('frontal');
    for (const objective of ['left', 'right', 'frontLeft', 'frontRight'] as const) expect(roleOf('offense', objective), objective).toBe('flank');
    // 守勢は、目標によらず守備（前の版で、守勢の部隊に目標が残っていても）
    expect(roleOf('defense', undefined)).toBe('guard');
    expect(roleOf('defense', 'left')).toBe('guard');
    expect(roleOf('reserve', undefined)).toBe('reserve');
    expect(roleOf('ambush', undefined)).toBe('ambush');
  });

  it('どの作戦・目標の組も、どれか 1 つの役割になり、その役割で選べる目標になっている', () => {
    for (const operation of ['offense', 'defense', 'reserve', 'ambush'] as const) {
      for (const objective of OBJECTIVE_IDS) {
        const role = roleOf(operation, objective);
        expect(ROLES[role].operation).toBe(operation);
        if (operation === 'offense') expect(ROLES[role].objectives).toContain(objective);
      }
    }
  });

  it('役割にするとき、今の目標がその役割で選べれば残し、選べなければ役割の既定の目標にする', () => {
    expect(roleSetup('frontal', 'front')).toEqual({ operation: 'offense', objective: 'front' });
    expect(roleSetup('frontal', 'left')).toEqual({ operation: 'offense', objective: 'base' });
    expect(roleSetup('flank', 'frontRight')).toEqual({ operation: 'offense', objective: 'frontRight' });
    // 迂回の既定は、盤面の左半分なら本陣左、右半分なら本陣右
    expect(roleSetup('flank', 'base')).toEqual({ operation: 'offense', objective: 'left' });
    expect(roleSetup('flank', undefined, false)).toEqual({ operation: 'offense', objective: 'right' });
    expect(roleSetup('guard', 'left')).toEqual({ operation: 'defense' });
    expect(roleSetup('reserve', 'left')).toEqual({ operation: 'reserve' });
    expect(roleSetup('ambush', 'left')).toEqual({ operation: 'ambush' });
  });

  it('役割の一覧は正面・迂回・守備・予備・待ち伏せで、目標はどれか 1 つの役割にだけ入る', () => {
    expect(ROLE_IDS.map((id) => ROLES[id].name)).toEqual(['正面', '迂回', '守備', '予備', '待ち伏せ']);
    const objectives = ROLE_IDS.flatMap((id) => [...ROLES[id].objectives]);
    expect([...objectives].sort()).toEqual([...OBJECTIVE_IDS].sort());
  });
});
