import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, TRAITS, type TraitId } from '../src/core';
import type { BattleEvent } from '../src/core/simulation';
import { PROTECT_RANGE } from '../src/data/aims';
import { aimAt, battleUnitId, demoConfig, demoLevels, demoTraits, runTraitDemo, TRAIT_DEMOS, type TraitDemo } from '../src/data/traitDemos';

const demoOf = (trait: TraitId) => TRAIT_DEMOS.find((d) => d.trait === trait)!;
const run = (trait: TraitId, level: string) => runTraitDemo(demoOf(trait), level as never);
const ME = battleUnitId('player', 'me');
/** 部隊 unit が選んだ狙いの一覧（選んだ順） */
const aims = (events: readonly BattleEvent[], unit = ME) =>
  events.flatMap((e) => (e.kind === 'order' && e.unit === unit && e.aim !== undefined ? [e.aim] : []));
const destroyed = (events: readonly BattleEvent[], unit: string) => events.some((e) => e.kind === 'destroyed' && e.unit === unit);

describe('個性の見本（#120）', () => {
  it('個性ごとに 1 つずつあり、最初に比べる段階は既定でない段階', () => {
    expect(new Set(TRAIT_DEMOS.map((d) => d.trait)).size).toBe(TRAIT_DEMOS.length);
    for (const demo of TRAIT_DEMOS) expect(demoLevels(demo), demo.trait).toContain(demo.initialLevel);
  });

  it.each(TRAIT_DEMOS.map((d) => [d.trait, d] as const))('%s: 武将が付くのは見る部隊だけで、左右の違いは見る個性だけ', (_, demo: TraitDemo) => {
    const none = demo.setup({ ...demo.requires, [demo.trait]: TRAITS[demo.trait].defaultLevel });
    for (const level of demoLevels(demo)) {
      const other = demo.setup({ ...demo.requires, [demo.trait]: level });
      const commanded = [...other.player.units, ...other.enemy.units].filter((u) => u.commanderId !== undefined);
      expect(commanded.map((u) => u.id)).toEqual([demo.subject]);
      // 見る部隊の個性を外すと、左右の配置はまったく同じ
      const strip = (setup: typeof none) => JSON.stringify(setup, (key, value) => (key === 'traits' ? undefined : value));
      expect(strip(other)).toBe(strip(none));
      expect(other.player.units.find((u) => u.id === demo.subject)!.traits).toEqual({ ...demo.requires, [demo.trait]: level });
    }
  });

  it('見本の設定は配置の範囲だけを広げ、ゲームの配置の決まりは変えない', () => {
    for (const demo of TRAIT_DEMOS) {
      const cfg = demoConfig(demo);
      expect(cfg.deployDepth).toBe(cfg.fieldSize);
      expect(cfg.timeLimit).toBe(demo.duration);
      expect({ ...cfg, deployDepth: DEFAULT_CONFIG.deployDepth, timeLimit: DEFAULT_CONFIG.timeLimit }).toEqual({ ...DEFAULT_CONFIG });
    }
    expect(DEFAULT_CONFIG.deployDepth).toBe(3);
  });

  it('aimAt は、その時刻までに最後に選んだ狙いを返す', () => {
    const events: BattleEvent[] = [
      { time: 0, kind: 'order', unit: ME, aim: 'raid', intent: { kind: 'goal' }, reaction: 'advance' },
      { time: 1, kind: 'order', unit: 'P:other', aim: 'post', intent: { kind: 'goal' }, reaction: 'advance' },
      { time: 2, kind: 'order', unit: ME, aim: 'matchup', intent: { kind: 'goal' }, reaction: 'advance' },
    ] as BattleEvent[];
    expect(aimAt(events, ME, 1.9)).toBe('raid');
    expect(aimAt(events, ME, 2)).toBe('matchup');
    expect(aimAt(events, 'P:none', 5)).toBeUndefined();
  });

  it('aimAt は、出来事が時刻の順に並んでいなくても、その時刻の狙いを返す（撃破の直後に狙いを変えたとき。#123 のレビュー）', () => {
    // 撃破はステップの終わりの時刻で、同じステップの指示より先に記録される
    const r = run('matchup', 'm2');
    const cavalry = battleUnitId('enemy', 'cavalry');
    const index = r.events.findIndex((e) => e.kind === 'destroyed' && e.unit === cavalry);
    const after = r.events.slice(index + 1).find((e) => e.kind === 'order' && e.unit === ME);
    if (after?.kind !== 'order') throw new Error('撃破のあとに指示がない');
    expect(after.time).toBeLessThan(r.events[index].time);
    expect(after.aim).toBe('raid');
    expect(aimAt(r.events, ME, after.time)).toBe('raid');
  });

  // 見どころ（point）に書いた動きを確かめる。決まりを変えて見本の動きが変わったら、説明を直す
  describe('相性', () => {
    it('相性なし: 敵の本陣へ向かい、道をふさぐ弓隊に倒される', () => {
      const r = run('matchup', 'none');
      expect(aims(r.events)).not.toContain('matchup');
      expect(destroyed(r.events, ME)).toBe(true);
    });
    it.each(['m1', 'm2', 'm3'])('相性 %s: 有利な騎馬隊を狙って倒す', (level) => {
      const r = run('matchup', level);
      expect(aims(r.events)[0]).toBe('matchup');
      expect(destroyed(r.events, battleUnitId('enemy', 'cavalry'))).toBe(true);
      expect(destroyed(r.events, ME)).toBe(false);
    });
  });

  describe('援護', () => {
    const ALLY = battleUnitId('player', 'ally');
    it('援護なし: 味方を置いて敵の本陣へ向かい、味方は倒される', () => {
      const r = run('support', 'none');
      expect(aims(r.events)).not.toContain('support');
      expect(destroyed(r.events, ALLY)).toBe(true);
    });
    it.each(['s1', 's2', 's3'])('援護 %s: 劣勢な味方の相手を倒し、味方を救う', (level) => {
      const r = run('support', level);
      expect(aims(r.events)[0]).toBe('support');
      expect(destroyed(r.events, battleUnitId('enemy', 'archer'))).toBe(true);
      expect(destroyed(r.events, ALLY)).toBe(false);
    });
  });

  describe('守り（#127）', () => {
    const CAVALRY = battleUnitId('enemy', 'cavalry');
    const LEVELS = ['near', 'normal', 'early', 'sighted'] as const;
    /** 迎え撃ちに出た時刻と、そのときの敵の、自軍の本陣からの距離 */
    const sortie = (level: string) => {
      const r = run('protect', level);
      const order = r.events.find((e) => e.kind === 'order' && e.unit === ME && e.aim === 'defend');
      if (!order) throw new Error(`${level}: 迎え撃ちに出ない`);
      const distanceAt = (time: number) => {
        const frame = r.frames.find((f) => f.time >= time - 1e-9)!;
        const enemy = frame.units.find((u) => u.id === CAVALRY)!;
        return Math.hypot(enemy.x - 5, enemy.y);
      };
      // previous: 1 つ前の判断の時刻（武将は commanderDecisionInterval ごとに判断する）の敵の距離。開戦と同時に出たときは undefined
      const before = order.time - DEFAULT_CONFIG.commanderDecisionInterval;
      return { r, time: order.time, distance: distanceAt(order.time), previous: before >= 0 ? distanceAt(before) : undefined };
    };

    it('見る部隊は左右とも守勢で、索敵 5', () => {
      const demo = demoOf('protect');
      for (const level of LEVELS) {
        const me = demo.setup(demoTraits(demo, level as never)).player.units[0];
        expect(me.operation).toBe('defense');
        expect(me.traits?.sight).toBe('r5');
      }
    });

    it.each(LEVELS)('守り %s: 持ち場で待ち、敵がその段階の距離に入ってから迎え撃ちに出て、敵を止める', (level) => {
      const { r, distance, previous } = sortie(level);
      const chosen = aims(r.events);
      // 出るまでに選ぶ狙いは「持ち場を守る」だけ（見えたらすぐは、開戦と同時に出るので待たない）
      expect(new Set(chosen.slice(0, chosen.indexOf('defend')))).toEqual(new Set(level === 'sighted' ? [] : ['post']));
      expect(distance).toBeLessThanOrEqual(PROTECT_RANGE[level] + 1e-9);
      // 1 つ前の判断のときは、まだ段階の距離の外にいた（入ってから最初の判断で出る。見えたらすぐは開戦と同時に出る）
      if (level === 'sighted') expect(previous).toBeUndefined();
      else expect(previous!).toBeGreaterThan(PROTECT_RANGE[level]);
      expect(destroyed(r.events, CAVALRY)).toBe(true);
      expect(destroyed(r.events, ME)).toBe(false);
      expect(r.reason).toBe('annihilation');
    });

    it('段階が早いほど先に出て、見えたらすぐは開戦と同時に出る', () => {
      const times = LEVELS.map((level) => sortie(level).time);
      for (let i = 1; i < times.length; i++) expect(times[i]).toBeLessThan(times[i - 1]);
      expect(times[3]).toBe(0);
    });

    it('早めと見えたらすぐは、ふつうより本陣から遠いところで敵とぶつかる', () => {
      const meet = (level: string) => {
        const frame = run('protect', level).frames.find((f) => f.units.some((u) => u.engaged))!;
        const enemy = frame.units.find((u) => u.id === CAVALRY)!;
        return Math.hypot(enemy.x - 5, enemy.y);
      };
      expect(meet('early')).toBeGreaterThan(meet('normal'));
      expect(meet('sighted')).toBeGreaterThan(meet('early'));
    });
  });
});
