import { EPS } from './config';
import type { Side, Vec } from './types';

export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec, k: number): Vec => ({ x: a.x * k, y: a.y * k });
export const len = (a: Vec): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * 向き d の角度。真横（d.y が 0）に向かうとき、atan2 は +0 と -0 で π と -π を返し分けるので、
 * 敵側は上下を反転した盤面で角度を求めてから符号を戻す。こうすると、上下反転した部隊の角度が正確に符号違いになる。
 */
export function headingOf(d: Vec, side: Side): number {
  const y = d.y === 0 ? 0 : d.y;
  return side === 'player' ? Math.atan2(y, d.x) : -Math.atan2(y === 0 ? 0 : -y, d.x);
}

/** 最初の経由点を向く。経路がなければ敵陣側を向く。 */
export function initialHeading(pos: Vec, path: Vec[], side: Side): number {
  const point = path.find((p) => dist(pos, p) > EPS);
  return point ? headingOf(sub(point, pos), side) : side === 'player' ? Math.PI / 2 : -Math.PI / 2;
}

/** a から b へ最大 maxStep だけ進んだ点 */
export function stepToward(a: Vec, b: Vec, maxStep: number): Vec {
  const d = sub(b, a);
  const l = len(d);
  if (l <= maxStep || l === 0) return { x: b.x, y: b.y };
  return add(a, scale(d, maxStep / l));
}

/**
 * 点 p から変位 d で動くとき、点 q を中心とする半径 r の円の内側に
 * 入らずに進める割合 t（0〜1）。最初から円の内側か境界で、さらに近づく方向なら 0。
 */
export function maxFractionOutsideCircle(p: Vec, d: Vec, q: Vec, r: number, eps: number): number {
  const f = sub(p, q);
  const a = d.x * d.x + d.y * d.y;
  if (a === 0) return 1;
  const b = 2 * (f.x * d.x + f.y * d.y);
  const c = f.x * f.x + f.y * f.y - r * r;
  if (c <= eps) {
    // 接線上では内積の丸め誤差を許す。変位の長さで補正し、判定をステップ幅に依存させない。
    return b < -2 * eps * Math.sqrt(a) ? 0 : 1;
  }
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return 1;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (t < 0 || t > 1) return 1;
  return t;
}
