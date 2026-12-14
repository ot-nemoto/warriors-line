import type { BattleEvent } from '../core/simulation';

/**
 * 戦闘画面の「表示する線」の「援護で向かう敵」（#180）で引く線を、戦闘の記録（events の order）から求める。
 * 援護で向かう敵は、部隊の位置の記録（frames）にはないので、最後に出た指示から読む。
 */

/** 向かう敵を変えたばかりとみなす長さ（秒）。武将が判断し直す間隔（0.5 秒）と同じにして、判断のたびの入れ替わりが続けて目立つようにする */
export const SUPPORT_SWITCH_WINDOW = 0.5;
const EPS = 1e-9;

/** ある時刻に、部隊が援護で向かっている敵 */
export interface SupportLine {
  /** 援護している部隊の id */
  unit: string;
  /** 向かっている敵の id */
  target: string;
  /** 直前の SUPPORT_SWITCH_WINDOW 秒以内に、援護で向かっていた別の敵から、この敵へ変えたか */
  switched: boolean;
}

/** 指示のうち、援護で敵へ向かうものなら、その敵の id */
type OrderStep = { time: number; target?: string };

/** 部隊ごとの指示の並び（時刻順）。戦闘の記録ごとに一度だけ作る */
export function supportOrders(events: readonly BattleEvent[]): Map<string, OrderStep[]> {
  const orders = new Map<string, OrderStep[]>();
  for (const e of events) {
    if (e.kind !== 'order') continue;
    const list = orders.get(e.unit) ?? [];
    list.push({ time: e.time, target: e.aim === 'support' && e.intent.kind === 'attack' ? e.intent.target : undefined });
    orders.set(e.unit, list);
  }
  return orders;
}

/**
 * 時刻 time に、援護で敵へ向かっている部隊と、その敵。
 * 変えたばかり（switched）は、援護で別の敵へ向かっていたところから変えて、まだ SUPPORT_SWITCH_WINDOW 秒たっていないとき。
 * 援護以外（敵の本陣を目指すなど）から援護に入ったときは、変えたばかりに数えない
 */
export function supportLinesAt(orders: ReadonlyMap<string, readonly OrderStep[]>, time: number): SupportLine[] {
  const lines: SupportLine[] = [];
  for (const [unit, list] of orders) {
    let i = -1;
    while (i + 1 < list.length && list[i + 1].time <= time + EPS) i++;
    const target = list[i]?.target;
    if (target === undefined) continue;
    // 同じ敵へ向かう指示が続いていれば、その最初の指示から数える
    let first = i;
    while (first > 0 && list[first - 1].target === target) first--;
    const previous = first > 0 ? list[first - 1].target : undefined;
    const switched = previous !== undefined && time - list[first].time < SUPPORT_SWITCH_WINDOW - EPS;
    lines.push({ unit, target, switched });
  }
  return lines;
}
