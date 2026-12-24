import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, traitLevels, type TraitId, type TraitSetup } from '../src/core';
import type { BattleEvent } from '../src/core/simulation';
import { OBJECTIVE_IDS, type Objective, type Operation } from '../src/core/operations';
import { PROTECT_RANGE } from '../src/data/aims';
import { aimAt, battleUnitId, DEMO_TRAITS, demoConfig, runTraitDemo, TRAIT_DEMOS, type TraitDemo } from '../src/data/traitDemos';

const ME = battleUnitId('player', 'me');
/** 部隊 unit が選んだ狙いの一覧（選んだ順） */
const aims = (events: readonly BattleEvent[], unit = ME) =>
  events.flatMap((e) => (e.kind === 'order' && e.unit === unit && e.aim !== undefined ? [e.aim] : []));
const destroyed = (events: readonly BattleEvent[], unit: string) => events.some((e) => e.kind === 'destroyed' && e.unit === unit);

describe('個性の見本（#120）', () => {
  it('見本の id は重ならず、最初の個性は選べる個性（索敵・迎撃・援護・指示・索敵時）だけを持つ（#140・#151・#157・#170・#172）', () => {
    expect(DEMO_TRAITS).toEqual(['sight', 'protect', 'support', 'orders', 'onSight']);
    expect(new Set(TRAIT_DEMOS.map((d) => d.id)).size).toBe(TRAIT_DEMOS.length);
    for (const demo of TRAIT_DEMOS) {
      for (const { traits } of demo.initial) expect(Object.keys(traits).every((k) => DEMO_TRAITS.includes(k as TraitId)), demo.id).toBe(true);
    }
  });

  it('見本は迎撃・援護（#138）・指示「目標」（#148）・個性「指示」（#172）・索敵時（#157）・誘引（#158 で到達後の見本として作り、#170 で索敵時の見本にした）。相性の見本（#131）、交戦・先読みの見本（#151）はない', () => {
    expect(TRAIT_DEMOS.map((d) => d.id)).toEqual(['protect', 'support', 'objective', 'orders', 'onSight', 'lure']);
  });

  it.each(TRAIT_DEMOS.map((d) => [d.id, d] as const))('%s: 武将が付くのは見る部隊（と opponents の敵）だけで、左右の違いは見る部隊の作戦・目標・個性だけ', (_, demo: TraitDemo) => {
    // 左右で作戦と目標も変えて確かめる
    const [left, right] = [
      demo.setup({ operation: 'offense', objective: 'base', traits: demo.initial[0].traits }),
      demo.setup({ operation: 'defense', objective: 'left', traits: demo.initial[1].traits }),
    ];
    const commanded = [...right.player.units, ...right.enemy.units].filter((u) => u.commanderId !== undefined);
    // 武将を付けるのは、見る部隊と、見本が opponents に挙げた敵だけ（#158）
    expect(commanded.map((u) => u.id)).toEqual([demo.subject, ...(demo.opponents ?? [])]);
    // 見る部隊の作戦と個性を外すと、左右の配置はまったく同じ
    const strip = (setup: typeof left) => JSON.stringify(setup, (key, value) => (key === 'traits' || key === 'operation' || key === 'objective' ? undefined : value));
    expect(strip(right)).toBe(strip(left));
    const subjectOf = (setup: typeof left) => setup.player.units.find((u) => u.id === demo.subject)!;
    expect(subjectOf(right)).toMatchObject({ operation: 'defense', objective: 'left', traits: demo.initial[1].traits });
    expect(subjectOf(left)).toMatchObject({ operation: 'offense', traits: demo.initial[0].traits });
  });

  it('見本の設定は盤面を 10 マスにして配置の範囲だけを広げ、ゲームの配置の決まりは変えない', () => {
    for (const demo of TRAIT_DEMOS) {
      const cfg = demoConfig(demo);
      expect(cfg.deployDepth).toBe(cfg.fieldSize);
      expect(cfg.timeLimit).toBe(demo.duration);
      // 見本は、場面を作った 10 マスの盤面のまま動かす（#203）
      expect(cfg.fieldSize).toBe(10);
      expect({ ...cfg, fieldSize: DEFAULT_CONFIG.fieldSize, deployDepth: DEFAULT_CONFIG.deployDepth, timeLimit: DEFAULT_CONFIG.timeLimit }).toEqual({ ...DEFAULT_CONFIG });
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
  describe('迎撃（#127・#131・#133・#135）', () => {
    const demo = TRAIT_DEMOS.find((d) => d.id === 'protect')!;
    const ENEMY = battleUnitId('enemy', 'spear');
    const PROTECTS = ['near', 'normal', 'early'] as const;
    const SIGHTS = ['r1', 'r2', 'r3', 'r4', 'r5'] as const;
    const run = (sight: string, protect: string, operation: 'offense' | 'defense' = 'defense') =>
      runTraitDemo(demo, { operation, traits: { sight, protect } as TraitSetup });
    /** 迎え撃ちに出た時刻と、そのときと 1 つ前の判断のときの、敵の見る部隊からの距離（迎撃の距離は自分から測る。#135） */
    const sortie = (sight: string, protect: string) => {
      const r = run(sight, protect);
      const order = r.events.find((e) => e.kind === 'order' && e.unit === ME && e.aim === 'defend');
      if (!order) throw new Error(`${sight}・${protect}: 迎え撃ちに出ない`);
      const distanceAt = (time: number) => {
        const frame = r.frames.find((f) => f.time >= time - 1e-9)!;
        const enemy = frame.units.find((u) => u.id === ENEMY)!;
        const me = frame.units.find((u) => u.id === ME)!;
        return Math.hypot(enemy.x - me.x, enemy.y - me.y);
      };
      // previous: 1 つ前の判断の時刻（武将は commanderDecisionInterval ごとに判断する）の敵の距離。開戦と同時に出たときは undefined
      const before = order.time - DEFAULT_CONFIG.commanderDecisionInterval;
      return { r, time: order.time, distance: distanceAt(order.time), previous: before >= 0 ? distanceAt(before) : undefined };
    };

    it('最初は左右とも守勢で、左が索敵 近距離・迎撃 標準、右が索敵 近距離・迎撃 積極', () => {
      expect(demo.initial).toEqual([
        { operation: 'defense', objective: 'base', traits: { sight: 'r2', protect: 'normal' } },
        { operation: 'defense', objective: 'base', traits: { sight: 'r2', protect: 'early' } },
      ]);
    });

    it('攻勢にすると、迎え撃ちに出ず、迎撃の距離の円も描かない（迎撃は守勢にだけ効く。#140）。本陣へ向かう敵は、追いつけるなら援護で止めに戻る（#176）', () => {
      for (const protect of PROTECTS) {
        // 索敵 中距離以上では、本陣へ向かう敵の槍隊が見えたときに追いつけるので、援護で止めに戻って倒す（見どころの説明）
        for (const sight of ['r3', 'r4', 'r5'] as const) {
          const r = run(sight, protect, 'offense');
          expect(aims(r.events), `${sight} ${protect}`).not.toContain('defend');
          expect(aims(r.events), `${sight} ${protect}`).toContain('support');
          expect(destroyed(r.events, ENEMY), `${sight} ${protect}`).toBe(true);
        }
        // 至近・近距離では、敵が見えたときには追いつけないので、敵の本陣へ向かい、先に着いて終わる
        for (const sight of ['r1', 'r2'] as const) {
          const r = run(sight, protect, 'offense');
          expect(aims(r.events), `${sight} ${protect}`).not.toContain('support');
          expect(destroyed(r.events, ENEMY), `${sight} ${protect}`).toBe(false);
          expect(r.reason, `${sight} ${protect}`).toBe('goal');
        }
      }
      expect(demo.range!({ operation: 'offense', objective: 'base', traits: { protect: 'early' } }, { x: 5, y: 2 })).toBeUndefined();
      expect(demo.range!({ operation: 'defense', objective: 'base', traits: { protect: 'early' } }, { x: 5, y: 2 })).toMatchObject({ radius: PROTECT_RANGE.early });
      expect(demo.noRangeNote).toBeDefined();
    });

    it.each(SIGHTS.flatMap((sight) => PROTECTS.map((protect) => [sight, protect] as const)))(
      '索敵 %s・迎撃 %s: 持ち場で待ってから迎え撃ちに出て、敵を止める',
      (sight, protect) => {
        const { r, time } = sortie(sight, protect);
        const chosen = aims(r.events);
        // 開戦と同時には出ず、出るまでに選ぶ狙いは「持ち場を守る」だけ
        expect(time).toBeGreaterThan(0);
        expect(new Set(chosen.slice(0, chosen.indexOf('defend')))).toEqual(new Set(['post']));
        expect(destroyed(r.events, ENEMY)).toBe(true);
        expect(destroyed(r.events, ME)).toBe(false);
        expect(r.reason).toBe('annihilation');
      },
    );

    it.each(['near', 'normal', 'early'] as const)('索敵 5・迎撃 %s: 敵がその段階の距離に入ってから、最初の判断で出る', (protect) => {
      const { distance, previous } = sortie('r5', protect);
      expect(distance).toBeLessThanOrEqual(PROTECT_RANGE[protect] + 1e-9);
      expect(previous!).toBeGreaterThan(PROTECT_RANGE[protect]);
    });

    it('索敵 5 では、迎撃の段階が上がるほど先に出る', () => {
      const times = PROTECTS.map((protect) => sortie('r5', protect).time);
      for (let i = 1; i < times.length; i++) expect(times[i]).toBeLessThan(times[i - 1]);
    });

    it('慎重・標準は、どの索敵でも同じ時刻に出る（迎撃の距離が索敵範囲より狭く、敵がその距離に入る前に見えている）', () => {
      for (const protect of ['near', 'normal'] as const) expect(new Set(SIGHTS.map((sight) => sortie(sight, protect).time)).size).toBe(1);
    });

    it('積極（4 マス）は、索敵範囲が 4 マスより狭いと、敵が見えてから出るので遅れる', () => {
      const time = (sight: string) => sortie(sight, 'early').time;
      // 至近（3 マス）では、標準（3 マス）と同じ時刻に出る
      expect(time('r1')).toBe(sortie('r1', 'normal').time);
      expect(time('r1')).toBeGreaterThan(time('r2'));
      expect(time('r2')).toBeGreaterThan(time('r3'));
      // 中距離（4 マス）より広ければ、索敵によらない
      expect(time('r4')).toBe(time('r3'));
      expect(time('r5')).toBe(time('r3'));
    });

    it('出る前に、敵が見えたら敵の方へ向きを変えておく（#135）', () => {
      // 索敵 超遠距離・迎撃 慎重：敵が見えてから出るまでに時間がある
      const r = run('r5', 'near');
      const firstFace = r.events.find((e) => e.kind === 'order' && e.unit === ME && e.intent.kind === 'hold' && e.intent.face === ENEMY);
      const out = r.events.find((e) => e.kind === 'order' && e.unit === ME && e.aim === 'defend')!;
      expect(firstFace!.time).toBeLessThan(out.time);
      // 出る直前には、敵の方を向いている
      const frame = r.frames.find((f) => f.time >= out.time - 1e-9)!;
      const me = frame.units.find((u) => u.id === ME)!;
      const enemy = frame.units.find((u) => u.id === ENEMY)!;
      const toward = Math.atan2(enemy.y - me.y, enemy.x - me.x);
      expect(Math.abs(Math.atan2(Math.sin(toward - me.heading), Math.cos(toward - me.heading)))).toBeLessThan(0.1);
    });

    it('積極は、標準より本陣から遠いところで敵とぶつかる（索敵 5）', () => {
      const meet = (protect: string) => {
        const frame = run('r5', protect).frames.find((f) => f.units.some((u) => u.engaged))!;
        const enemy = frame.units.find((u) => u.id === ENEMY)!;
        return Math.hypot(enemy.x - 5, enemy.y);
      };
      expect(meet('early')).toBeGreaterThan(meet('normal'));
    });
  });

  describe('援護（#174）', () => {
    const demo = TRAIT_DEMOS.find((d) => d.id === 'support')!;
    const P_NEAR = battleUnitId('player', 'near');
    const P_BASE = battleUnitId('player', 'base');
    const P_FAR = battleUnitId('player', 'far');
    const E_NEAR = battleUnitId('enemy', 'near');
    const E_BASE = battleUnitId('enemy', 'base');
    const E_FAR = battleUnitId('enemy', 'far');
    const LEVELS = ['near', 'danger', 'efficient'] as const;
    const run = (support: (typeof LEVELS)[number], operation: 'offense' | 'defense' = 'offense') =>
      runTraitDemo(demo, { operation, traits: { support } });
    const destroyedAt = (events: readonly BattleEvent[], unit: string) =>
      events.find((e) => e.kind === 'destroyed' && e.unit === unit)?.time;
    /** 見る部隊が最初に援護で狙った敵 */
    const firstSupport = (events: readonly BattleEvent[]) => {
      const order = events.find((e) => e.kind === 'order' && e.unit === ME && e.aim === 'support');
      return order?.kind === 'order' && order.intent.kind === 'attack' ? order.intent.target : undefined;
    };

    it('最初は左右とも攻勢で、左が一番危険、右が一番効率', () => {
      expect(demo.initial).toEqual([
        { operation: 'offense', objective: 'base', traits: { support: 'danger' } },
        { operation: 'offense', objective: 'base', traits: { support: 'efficient' } },
      ]);
    });

    it('近くでは、一番早く着ける右上の戦いへ向かって敵の槍隊を倒すが、左下と右の味方は倒れる', () => {
      const { events } = run('near');
      expect(firstSupport(events)).toBe(E_NEAR);
      expect(destroyed(events, E_NEAR)).toBe(true);
      expect(destroyed(events, P_NEAR)).toBe(false);
      expect(destroyed(events, P_BASE)).toBe(true);
      expect(destroyed(events, P_FAR)).toBe(true);
    });

    it('一番危険では、自軍の本陣に近い左下の戦いへ向かい、弓隊を倒して左下の味方を救う。右の味方は倒れる', () => {
      const { events } = run('danger');
      expect(firstSupport(events)).toBe(E_BASE);
      expect(destroyedAt(events, E_BASE)!).toBeLessThan(destroyedAt(events, P_FAR)!);
      expect(destroyed(events, P_BASE)).toBe(false);
      expect(destroyed(events, P_FAR)).toBe(true);
    });

    it('一番効率では、背を向けた右の弓隊へ後ろから当たって倒し、右の味方を救う。左下の味方は倒れる', () => {
      const { events } = run('efficient');
      expect(firstSupport(events)).toBe(E_FAR);
      expect(destroyedAt(events, E_FAR)!).toBeLessThan(destroyedAt(events, E_BASE) ?? Infinity);
      expect(destroyed(events, P_FAR)).toBe(false);
      expect(destroyed(events, P_BASE)).toBe(true);
    });

    it('三つの段階は、最初に助ける戦いがすべて違う', () => {
      expect(new Set(LEVELS.map((level) => firstSupport(run(level).events))).size).toBe(3);
    });

    it('守勢にすると、敵の本陣へ向かわず、迎撃で近づいた敵を迎え撃ちに出るのが先になる', () => {
      expect(aims(run('danger').events)).toContain('raid');
      for (const support of LEVELS) {
        const { events } = run(support, 'defense');
        expect(aims(events), support).not.toContain('raid');
        expect(aims(events)[0], support).toBe('defend');
      }
    });
  });

  describe('指示「目標」（#148）', () => {
    const demo = TRAIT_DEMOS.find((d) => d.id === 'objective')!;
    const run = (objective: Objective, operation: Operation = 'offense', traits: TraitSetup = {}) => runTraitDemo(demo, { operation, objective, traits });
    const selfAt = (result: ReturnType<typeof run>) => result.frames.flatMap((f) => f.units.filter((u) => u.id === ME));
    const closest = (result: ReturnType<typeof run>, point: { x: number; y: number }) =>
      Math.min(...selfAt(result).map((u) => Math.hypot(u.x - point.x, u.y - point.y)));

    it('本陣では、正面の槍隊を押し通そうとして、相性で負けて倒れる', () => {
      const result = run('base');
      expect(new Set(aims(result.events))).toEqual(new Set(['raid']));
      expect(result).toMatchObject({ winner: 'enemy', reason: 'annihilation' });
    });

    it.each([
      ['left', { x: 1, y: 9 }],
      ['right', { x: 9, y: 9 }],
      ['frontLeft', { x: 1, y: 7 }],
    ] as const)('%s では、地点を経由して（地点から 0.5 マス以内を通って）敵の本陣に着く', (objective, point) => {
      const result = run(objective);
      expect(aims(result.events)[0]).toBe('objective');
      expect(aims(result.events).at(-1)).toBe('raid');
      expect(closest(result, point)).toBeLessThanOrEqual(0.5);
      expect(result).toMatchObject({ winner: 'player', reason: 'goal' });
    });

    it('すり抜けでは、正面の槍隊の脇を抜けて、敵の本陣に着く（#212）', () => {
      const result = run('slip');
      expect(new Set(aims(result.events))).toEqual(new Set(['raid']));
      expect(result.events.some((e) => e.kind === 'contact')).toBe(false);
      expect(result).toMatchObject({ winner: 'player', reason: 'goal' });
    });

    it.each(['front', 'frontRight'] as const)('%s では、地点を経由したあと、槍隊にぶつかって倒れる', (objective) => {
      const result = run(objective);
      expect(aims(result.events)).toEqual(['objective', 'raid']);
      expect(result).toMatchObject({ winner: 'enemy', reason: 'annihilation' });
    });

    it('守勢では目標は効かず、持ち場で待つ', () => {
      for (const objective of OBJECTIVE_IDS) {
        const result = run(objective, 'defense');
        expect(aims(result.events), objective).not.toContain('objective');
        expect(result.reason, objective).toBe('timeout');
      }
    });
  });

  describe('指示（#172）', () => {
    const demo = TRAIT_DEMOS.find((d) => d.id === 'orders')!;
    const ARCHER = battleUnitId('enemy', 'archer');
    const run = (traits: TraitSetup, objective: Objective = 'frontLeft', operation: Operation = 'offense') => runTraitDemo(demo, { operation, objective, traits });
    const aimSteps = (events: readonly BattleEvent[]) => aims(events).filter((aim, i, all) => i === 0 || all[i - 1] !== aim);

    it('最初は左右とも攻勢・目標「本陣手前左」・索敵時「突撃」で、左が忠実、右が軽視', () => {
      expect(demo.initial).toEqual([
        { operation: 'offense', objective: 'frontLeft', traits: { orders: 'faithful', onSight: 'attack' } },
        { operation: 'offense', objective: 'frontLeft', traits: { orders: 'disregard', onSight: 'attack' } },
      ]);
    });

    it('忠実では、見えた弓隊に構わず地点へ向かい、着いたあとは索敵時に従って、本陣へ向かう途中で見えた弓隊を倒す', () => {
      const result = run({ orders: 'faithful', onSight: 'attack' });
      expect(aimSteps(result.events)).toEqual(['objective', 'raid', 'attack', 'raid']);
      // 弓隊へ向かうのは、地点に着いて（目標の地点へ向かう狙いが終わって）から
      const firstAttack = result.events.find((e) => e.kind === 'order' && e.unit === ME && e.aim === 'attack')!;
      const arrived = result.events.find((e) => e.kind === 'order' && e.unit === ME && e.aim === 'raid')!;
      expect(firstAttack.time).toBeGreaterThan(arrived.time);
      expect(destroyed(result.events, ARCHER)).toBe(true);
      expect(result).toMatchObject({ winner: 'player', reason: 'goal' });
    });

    it('軽視では、地点へ向かう途中で弓隊が見えたところで向かって倒し、地点へ戻ってから敵の本陣に着く', () => {
      const result = run({ orders: 'disregard', onSight: 'attack' });
      expect(aimSteps(result.events)).toEqual(['objective', 'attack', 'objective', 'raid']);
      expect(destroyed(result.events, ARCHER)).toBe(true);
      expect(result).toMatchObject({ winner: 'player', reason: 'goal' });
    });

    it('索敵時が直進なら、指示によらず、弓隊に構わず敵の本陣に着く（既定）', () => {
      for (const orders of ['faithful', 'disregard'] as const) {
        const result = run({ orders, onSight: 'proceed' });
        expect(aimSteps(result.events), orders).toEqual(['objective', 'raid']);
        expect(destroyed(result.events, ARCHER), orders).toBe(false);
        expect(result, orders).toMatchObject({ winner: 'player', reason: 'goal' });
      }
    });

    it('目標が本陣なら経由する地点がないので、忠実では本陣に着くまで索敵時は効かない', () => {
      const frames = (onSight: TraitSetup['onSight']) => JSON.stringify(run({ orders: 'faithful', onSight }, 'base').frames);
      for (const level of ['attack', 'lure', 'stop'] as const) expect(frames(level), level).toBe(frames('proceed'));
    });

    it('軽視でどう対処するかは索敵時で決まる（静観なら、弓隊の前で止まったまま時間切れ）', () => {
      const result = run({ orders: 'disregard', onSight: 'stop' });
      expect(aimSteps(result.events)).toEqual(['objective', 'halt']);
      expect(result.reason).toBe('timeout');
    });

    it('守勢では指示は効かず、忠実と軽視で同じ動きになる（攻勢なら、同じ索敵時で動きが変わる）', () => {
      const frames = (orders: TraitSetup['orders'], operation: Operation) =>
        JSON.stringify(run({ orders, onSight: 'attack' }, 'frontLeft', operation).frames);
      expect(frames('disregard', 'offense')).not.toBe(frames('faithful', 'offense'));
      expect(frames('disregard', 'defense')).toBe(frames('faithful', 'defense'));
    });
  });

  describe('索敵時（#157）', () => {
    const demo = TRAIT_DEMOS.find((d) => d.id === 'onSight')!;
    // 索敵時が効くよう、指示は指定がなければ「軽視」で見る（#172）
    const run = (onSight: TraitSetup['onSight'], operation: Operation = 'offense', orders: TraitSetup['orders'] = 'disregard') =>
      runTraitDemo(demo, { operation, objective: 'base', traits: { orders, onSight } });

    it('最初は左右とも攻勢で、左が忠実、右が軽視・有利攻（#172）', () => {
      expect(demo.initial).toEqual([
        { operation: 'offense', objective: 'base', traits: { orders: 'faithful' } },
        { operation: 'offense', objective: 'base', traits: { orders: 'disregard', onSight: 'favorable' } },
      ]);
    });

    it('忠実では、索敵時の段階にかかわらず、どの敵にも向かわず、敵の本陣に着く（#172）', () => {
      for (const level of traitLevels('onSight')) {
        const result = run(level, 'offense', 'faithful');
        expect(new Set(aims(result.events)), level).toEqual(new Set(['raid']));
        expect(result, level).toMatchObject({ winner: 'player', reason: 'goal' });
      }
    });

    it('有利攻では、槍隊には向かわず、弓隊を倒してから敵の本陣に着く', () => {
      const result = run('favorable');
      expect(aims(result.events)).toEqual(['raid', 'favorable', 'raid']);
      expect(destroyed(result.events, battleUnitId('enemy', 'archer'))).toBe(true);
      expect(destroyed(result.events, battleUnitId('enemy', 'spear'))).toBe(false);
      expect(result).toMatchObject({ winner: 'player', reason: 'goal' });
    });

    it('突撃では、一番近い槍隊へ向かい、相性で負けて倒れる', () => {
      const result = run('attack');
      expect(aims(result.events)).toEqual(['attack']);
      expect(result).toMatchObject({ winner: 'enemy', reason: 'annihilation' });
    });

    it('互角攻では、弓隊を倒したあと騎馬隊へ向かう', () => {
      const result = run('even');
      expect(aims(result.events)).toEqual(['raid', 'even', 'raid', 'even']);
      expect(destroyed(result.events, battleUnitId('enemy', 'archer'))).toBe(true);
    });

    it('静観では、はじめから見えている槍隊の前で止まったまま、時間切れになる', () => {
      const result = run('stop');
      expect(new Set(aims(result.events))).toEqual(new Set(['halt']));
      expect(result.reason).toBe('timeout');
    });


    it('守勢では索敵時は効かず、どの段階でも同じ動きになる', () => {
      const base = JSON.stringify(aims(run('attack', 'defense', 'faithful').events));
      for (const level of ['attack', 'favorable', 'even', 'stop', 'lure'] as const) expect(JSON.stringify(aims(run(level, 'defense').events)), level).toBe(base);
    });
  });

  describe('誘引（#158 で到達後の見本として作り、#170 で索敵時の見本にした）', () => {
    const demo = TRAIT_DEMOS.find((d) => d.id === 'lure')!;
    const GUARD = battleUnitId('enemy', 'guard');
    const POST = { x: 4, y: 8.27 };
    // 索敵時が効くよう、指示は指定がなければ「軽視」で見る（#172）
    const run = (traits: TraitSetup, objective: Objective = 'frontLeft', operation: Operation = 'offense') =>
      runTraitDemo(demo, { operation, objective, traits: { orders: 'disregard', ...traits } });
    /** 狙いの一覧（続けて同じ狙いは 1 つにまとめる。指示が変わるたびに出来事が残るため） */
    const aimSteps = (events: readonly BattleEvent[]) => aims(events).filter((aim, i, all) => i === 0 || all[i - 1] !== aim);
    /** 接敵したときに、守りの敵が持ち場から出ていた距離 */
    const pulled = (result: ReturnType<typeof run>) => {
      const contact = result.events.find((e) => e.kind === 'contact')!;
      const guard = result.frames[Math.round(contact.time / demoConfig(demo).dt)].units.find((u) => u.id === GUARD)!;
      return Math.hypot(guard.x - POST.x, guard.y - POST.y);
    };

    it('最初は左右とも攻勢・目標「本陣手前左」で、左が忠実、右が軽視・誘引（#172）', () => {
      expect(demo.initial).toEqual([
        { operation: 'offense', objective: 'frontLeft', traits: { orders: 'faithful' } },
        { operation: 'offense', objective: 'frontLeft', traits: { orders: 'disregard', onSight: 'lure' } },
      ]);
    });

    it('忠実・直進では、地点に着いたあと敵の本陣へ向かい、迎え撃ちに出た敵に負ける。軽視・有利攻も、有利な敵がいないので同じ', () => {
      for (const traits of [{ orders: 'faithful', onSight: 'proceed' }, { onSight: 'favorable' }] as const) {
        const level = JSON.stringify(traits);
        const result = run(traits);
        expect(aimSteps(result.events), level).toEqual(['objective', 'raid']);
        expect(result, level).toMatchObject({ winner: 'enemy', reason: 'annihilation' });
        expect(pulled(result), level).toBeLessThan(1);
      }
    });

    it('誘引では、地点へ向かう途中で敵へ近づき、敵が出てきたら後退して、持ち場から 4 マス以上引き出してから正面から戦う', () => {
      const result = run({ onSight: 'lure' });
      expect(aimSteps(result.events)).toEqual(['objective', 'lure']);
      const intents = result.events.flatMap((e) => (e.kind === 'order' && e.unit === ME ? [e.intent.kind] : []));
      // 敵から 2.9 マスの地点へ向かう途中、3 マスに入ったところで敵が出てくるので、止まらずに後退へ移る（接敵したあとは、相手へ向かう指示になる）
      expect(intents.filter((kind, i, all) => i === 0 || all[i - 1] !== kind)).toEqual(['move', 'backstep', 'attack']);
      expect(pulled(result)).toBeGreaterThan(4);
      expect(result).toMatchObject({ winner: 'draw', reason: 'annihilation' });
    });

    it('忠実で誘引にすると、地点に着くまでは敵に構わず進み、着いたところで誘い出す（#172）', () => {
      const result = run({ orders: 'faithful', onSight: 'lure' });
      expect(aimSteps(result.events)).toEqual(['objective', 'lure']);
      expect(pulled(result)).toBeGreaterThan(4);
      expect(result).toMatchObject({ winner: 'draw', reason: 'annihilation' });
    });

    it('互角攻では、敵が見えたらすぐ向かい、敵の持ち場の近くで正面から戦う（引き分け）', () => {
      const result = run({ onSight: 'even' });
      expect(aimSteps(result.events)).toEqual(['objective', 'even']);
      expect(result).toMatchObject({ winner: 'draw', reason: 'annihilation' });
      expect(pulled(result)).toBeLessThan(1);
    });

    it('目標を本陣にしても誘引は効き、守勢にすると効かない', () => {
      const base = run({ onSight: 'lure' }, 'base');
      expect(aims(base.events)).toContain('lure');
      expect(pulled(base)).toBeGreaterThan(3);
      expect(aims(run({ onSight: 'lure' }, 'frontLeft', 'defense').events)).not.toContain('lure');
    });
  });
});
