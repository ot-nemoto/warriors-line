import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type TraitId, type TraitSetup } from '../src/core';
import type { BattleEvent } from '../src/core/simulation';
import { PROTECT_RANGE } from '../src/data/aims';
import { aimAt, battleUnitId, demoConfig, runTraitDemo, TRAIT_DEMOS, type TraitDemo } from '../src/data/traitDemos';

const ME = battleUnitId('player', 'me');
/** 部隊 unit が選んだ狙いの一覧（選んだ順） */
const aims = (events: readonly BattleEvent[], unit = ME) =>
  events.flatMap((e) => (e.kind === 'order' && e.unit === unit && e.aim !== undefined ? [e.aim] : []));
const destroyed = (events: readonly BattleEvent[], unit: string) => events.some((e) => e.kind === 'destroyed' && e.unit === unit);

describe('個性の見本（#120）', () => {
  it('見本の id は重ならず、最初の個性は選べる個性だけを持つ', () => {
    expect(new Set(TRAIT_DEMOS.map((d) => d.id)).size).toBe(TRAIT_DEMOS.length);
    for (const demo of TRAIT_DEMOS) {
      for (const traits of demo.initial) expect(Object.keys(traits).every((k) => demo.choices.includes(k as TraitId)), demo.id).toBe(true);
    }
  });

  it('相性・援護の見本はない（動きの決まりが固まっていないので外した。#131）', () => {
    expect(TRAIT_DEMOS.map((d) => d.id)).toEqual(['protect']);
  });

  it.each(TRAIT_DEMOS.map((d) => [d.id, d] as const))('%s: 武将が付くのは見る部隊だけで、左右の違いは見る部隊の個性だけ', (_, demo: TraitDemo) => {
    const [left, right] = demo.initial.map((traits) => demo.setup(traits));
    const commanded = [...right.player.units, ...right.enemy.units].filter((u) => u.commanderId !== undefined);
    expect(commanded.map((u) => u.id)).toEqual([demo.subject]);
    // 見る部隊の個性を外すと、左右の配置はまったく同じ
    const strip = (setup: typeof left) => JSON.stringify(setup, (key, value) => (key === 'traits' ? undefined : value));
    expect(strip(right)).toBe(strip(left));
    expect(right.player.units.find((u) => u.id === demo.subject)!.traits).toEqual(demo.initial[1]);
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
    const events: BattleEvent[] = [
      { time: 1, kind: 'order', unit: ME, aim: 'defend', intent: { kind: 'goal' }, reaction: 'advance' },
      { time: 2.05, kind: 'destroyed', unit: 'E:cavalry' },
      { time: 2, kind: 'order', unit: ME, aim: 'post', intent: { kind: 'goal' }, reaction: 'advance' },
    ] as BattleEvent[];
    expect(aimAt(events, ME, 2)).toBe('post');
  });

  // 見どころ（point）に書いた動きを確かめる。決まりを変えて見本の動きが変わったら、説明を直す
  describe('守り（#127・#131）', () => {
    const demo = TRAIT_DEMOS.find((d) => d.id === 'protect')!;
    const CAVALRY = battleUnitId('enemy', 'cavalry');
    const PROTECTS = ['near', 'normal', 'early', 'sighted'] as const;
    const SIGHTS = ['r1', 'r2', 'r3', 'r4', 'r5'] as const;
    const run = (sight: string, protect: string) => runTraitDemo(demo, { sight, protect } as TraitSetup);
    /** 迎え撃ちに出た時刻と、そのときと 1 つ前の判断のときの、敵の自軍の本陣からの距離 */
    const sortie = (sight: string, protect: string) => {
      const r = run(sight, protect);
      const order = r.events.find((e) => e.kind === 'order' && e.unit === ME && e.aim === 'defend');
      if (!order) throw new Error(`${sight}・${protect}: 迎え撃ちに出ない`);
      const distanceAt = (time: number) => {
        const frame = r.frames.find((f) => f.time >= time - 1e-9)!;
        const enemy = frame.units.find((u) => u.id === CAVALRY)!;
        return Math.hypot(enemy.x - 5, enemy.y);
      };
      // previous: 1 つ前の判断の時刻（武将は commanderDecisionInterval ごとに判断する）の敵の距離。開戦と同時に出たときは undefined
      const before = order.time - DEFAULT_CONFIG.commanderDecisionInterval;
      return { r, time: order.time, distance: distanceAt(order.time), previous: before >= 0 ? distanceAt(before) : undefined };
    };

    it('見る部隊は左右とも守勢で、選べるのは索敵と守り。最初は左が索敵 2・ふつう、右が索敵 2・早め', () => {
      expect(demo.choices).toEqual(['sight', 'protect']);
      expect(demo.initial).toEqual([{ sight: 'r2', protect: 'normal' }, { sight: 'r2', protect: 'early' }]);
      for (const traits of demo.initial) expect(demo.setup(traits).player.units[0].operation).toBe('defense');
    });

    it.each(SIGHTS.flatMap((sight) => PROTECTS.map((protect) => [sight, protect] as const)))(
      '索敵 %s・守り %s: 持ち場で待ってから迎え撃ちに出て、敵を止める',
      (sight, protect) => {
        const { r, time } = sortie(sight, protect);
        const chosen = aims(r.events);
        // 出るまでに選ぶ狙いは「持ち場を守る」だけ（開戦と同時に出るときは待たない）
        expect(new Set(chosen.slice(0, chosen.indexOf('defend')))).toEqual(new Set(time === 0 ? [] : ['post']));
        expect(destroyed(r.events, CAVALRY)).toBe(true);
        expect(destroyed(r.events, ME)).toBe(false);
        expect(r.reason).toBe('annihilation');
      },
    );

    it.each(['near', 'normal', 'early'] as const)('索敵 5・守り %s: 敵がその段階の距離に入ってから、最初の判断で出る', (protect) => {
      const { distance, previous } = sortie('r5', protect);
      expect(distance).toBeLessThanOrEqual(PROTECT_RANGE[protect] + 1e-9);
      expect(previous!).toBeGreaterThan(PROTECT_RANGE[protect]);
    });

    it('索敵 5 では、段階が早いほど先に出て、見えたらすぐは開戦と同時に出る', () => {
      const times = PROTECTS.map((protect) => sortie('r5', protect).time);
      for (let i = 1; i < times.length; i++) expect(times[i]).toBeLessThan(times[i - 1]);
      expect(times[3]).toBe(0);
    });

    it('見えたらすぐは、索敵が狭いほど遅く出る（敵が索敵範囲に入って見えてから出る）', () => {
      const times = SIGHTS.map((sight) => sortie(sight, 'sighted').time);
      for (let i = 1; i < times.length; i++) expect(times[i]).toBeLessThan(times[i - 1]);
    });

    it('早めでも、索敵 1 では敵がまだ見えていないので、索敵 5 より遅く出る', () => {
      const { r, time } = sortie('r1', 'early');
      expect(time).toBeGreaterThan(sortie('r5', 'early').time);
      const enemyAt = (t: number) => r.frames.find((f) => f.time >= t - 1e-9)!.units.find((u) => u.id === CAVALRY)!;
      // 1 つ前の判断のとき、敵はもう守る距離（5 マス）の中にいたが、索敵範囲（2.5 マス）の外で見えていなかった
      const before = enemyAt(time - DEFAULT_CONFIG.commanderDecisionInterval);
      expect(Math.hypot(before.x - 5, before.y)).toBeLessThanOrEqual(PROTECT_RANGE.early);
      expect(Math.hypot(before.x - 5, before.y - 2)).toBeGreaterThan(DEFAULT_CONFIG.sightRange.r1);
      // 出たときは、見えていた（持ち場 (5, 2) から索敵範囲の中）
      const at = enemyAt(time);
      expect(Math.hypot(at.x - 5, at.y - 2)).toBeLessThanOrEqual(DEFAULT_CONFIG.sightRange.r1 + 1e-9);
    });

    it('早めと見えたらすぐは、ふつうより本陣から遠いところで敵とぶつかる（索敵 5）', () => {
      const meet = (protect: string) => {
        const frame = run('r5', protect).frames.find((f) => f.units.some((u) => u.engaged))!;
        const enemy = frame.units.find((u) => u.id === CAVALRY)!;
        return Math.hypot(enemy.x - 5, enemy.y);
      };
      expect(meet('early')).toBeGreaterThan(meet('normal'));
      expect(meet('sighted')).toBeGreaterThan(meet('early'));
    });
  });
});
