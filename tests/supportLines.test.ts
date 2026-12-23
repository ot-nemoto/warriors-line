import { describe, expect, it } from 'vitest';
import type { BattleEvent } from '../src/core/simulation';
import { runBattle } from '../src/core';
import { makeConfig } from './helpers';
import { COMMANDERS } from '../src/data/commanders';
import { getPreset, mirrorArmy } from '../src/data/presets';
import { SUPPORT_SWITCH_WINDOW, supportLinesAt, supportOrders } from '../src/ui/supportLines';

const support = (time: number, unit: string, target: string): BattleEvent =>
  ({ time, kind: 'order', unit, aim: 'support', intent: { kind: 'attack', target }, reaction: 'advance' });
const raid = (time: number, unit: string): BattleEvent =>
  ({ time, kind: 'order', unit, aim: 'raid', intent: { kind: 'goal' }, reaction: 'pass' });

describe('援護で向かう敵への線（#180）', () => {
  it('最後の指示が援護なら、その敵へ線を引く。援護でない指示のあとは引かない', () => {
    const orders = supportOrders([raid(0, 'P:a'), support(2, 'P:a', 'E:x'), raid(5, 'P:a')]);
    expect(supportLinesAt(orders, 1)).toEqual([]);
    expect(supportLinesAt(orders, 2)).toEqual([{ unit: 'P:a', target: 'E:x', switched: false }]);
    expect(supportLinesAt(orders, 4.9)).toEqual([{ unit: 'P:a', target: 'E:x', switched: false }]);
    expect(supportLinesAt(orders, 5)).toEqual([]);
  });

  it('援護で向かう敵を変えたら、0.5 秒の間だけ「変えたばかり」にする', () => {
    const orders = supportOrders([support(2, 'P:a', 'E:x'), support(3, 'P:a', 'E:y')]);
    expect(supportLinesAt(orders, 3)).toEqual([{ unit: 'P:a', target: 'E:y', switched: true }]);
    expect(supportLinesAt(orders, 3 + SUPPORT_SWITCH_WINDOW - 0.05)[0].switched).toBe(true);
    expect(supportLinesAt(orders, 3 + SUPPORT_SWITCH_WINDOW)[0].switched).toBe(false);
  });

  it('同じ敵への指示が続いても、変えた時刻から数える', () => {
    const orders = supportOrders([support(2, 'P:a', 'E:x'), support(3, 'P:a', 'E:y'), support(3.2, 'P:a', 'E:y')]);
    expect(supportLinesAt(orders, 3.4)[0]).toEqual({ unit: 'P:a', target: 'E:y', switched: true });
    expect(supportLinesAt(orders, 3.6)[0].switched).toBe(false);
  });

  it('援護以外から援護に入ったときは、変えたばかりに数えない', () => {
    const orders = supportOrders([support(1, 'P:a', 'E:x'), raid(2, 'P:a'), support(2.5, 'P:a', 'E:y')]);
    expect(supportLinesAt(orders, 2.6)).toEqual([{ unit: 'P:a', target: 'E:y', switched: false }]);
  });

  it('部隊ごとに別々に求める', () => {
    const orders = supportOrders([support(1, 'P:a', 'E:x'), support(1, 'E:b', 'P:c'), support(1.5, 'E:b', 'P:d')]);
    expect(supportLinesAt(orders, 1.6)).toEqual([
      { unit: 'P:a', target: 'E:x', switched: false },
      { unit: 'E:b', target: 'P:d', switched: true },
    ]);
  });

  it('実際の対戦の記録から、援護で向かう敵を読める', () => {
    const units = getPreset('standard').army.units;
    const enemy = { units: units.map((u) => ({ ...u, traits: { orders: 'disregard' as const, onSight: 'attack' as const } })) };
    const result = runBattle({ player: mirrorArmy({ units }), enemy }, makeConfig(), COMMANDERS);
    const orders = supportOrders(result.events);
    const times = result.frames.map((f) => f.time);
    const lines = times.flatMap((t) => supportLinesAt(orders, t));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((line) => line.switched)).toBe(true);
    for (const line of lines) expect(line.unit.slice(0, 2)).not.toBe(line.target.slice(0, 2));
  });
});
