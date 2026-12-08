import type { GameConfig } from '../core/config';
import type { BattleRipple, Side, UnitType, Vec } from '../core/types';
import { deployRange } from '../core/validate';
import type { FieldLineVisibility } from './state';

/** 画面表示用の定数（ゲームの数値ではない） */
export const VIEW = {
  scale: 56,
  margin: 16,
};

export const TYPE_LABEL: Record<UnitType, string> = { spear: '槍', cavalry: '騎', archer: '弓' };
export const TYPE_NAME: Record<UnitType, string> = { spear: '槍隊', cavalry: '騎馬隊', archer: '弓隊' };
const TYPE_COLOR: Record<UnitType, string> = { spear: '#f0c419', cavalry: '#3fb26b', archer: '#a374e0' };
const ALERT_COLOR = '#a64b1c';
const COMMANDER_MARK_COLOR = '#3b3f4a';
const SIGHT_RANGE_COLOR = '#7177a8';
const MOVEMENT_RANGE_COLOR = '#286c69';
const SIDE_COLOR: Record<Side, string> = { player: '#2f6fd6', enemy: '#d0413b' };
export const MARCH_ROUTE_COLOR: Record<Side, string> = { player: SIDE_COLOR.player, enemy: '#d64b79' };
export const ORDER_COLORS = ['#ff8c1a', '#17b6c4', '#e0479e', '#7cc242', '#8a6cff', '#f25c54', '#3aa0ff', '#c9a227', '#4fd1a5', '#b07cf0'];

/** 戦場座標 ⇔ 画面座標。プレイヤー（y 小）が画面下になるよう上下を反転する */
export class View {
  constructor(public cfg: GameConfig) {}
  get size(): number {
    return this.cfg.fieldSize * VIEW.scale + VIEW.margin * 2;
  }
  toScreen(p: Vec): Vec {
    return { x: VIEW.margin + p.x * VIEW.scale, y: VIEW.margin + (this.cfg.fieldSize - p.y) * VIEW.scale };
  }
  toField(s: Vec): Vec {
    return { x: (s.x - VIEW.margin) / VIEW.scale, y: this.cfg.fieldSize - (s.y - VIEW.margin) / VIEW.scale };
  }
}

export function setupCanvas(canvas: HTMLCanvasElement, view: View): CanvasRenderingContext2D {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = view.size * dpr;
  canvas.height = view.size * dpr;
  canvas.style.width = `${view.size}px`;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/** 戦場・配置範囲・本陣 */
export function drawField(ctx: CanvasRenderingContext2D, view: View, showDeploy: Side[]): void {
  const cfg = view.cfg;
  const s = VIEW.scale;
  ctx.clearRect(0, 0, view.size, view.size);
  ctx.fillStyle = '#eef0e6';
  ctx.fillRect(VIEW.margin, VIEW.margin, cfg.fieldSize * s, cfg.fieldSize * s);
  for (const side of showDeploy) {
    const { yMin, yMax } = deployRange(side, cfg);
    const a = view.toScreen({ x: 0, y: yMax });
    ctx.fillStyle = side === 'player' ? 'rgba(47,111,214,0.10)' : 'rgba(208,65,59,0.10)';
    ctx.fillRect(a.x, a.y, cfg.fieldSize * s, (yMax - yMin) * s);
    ctx.strokeStyle = side === 'player' ? 'rgba(47,111,214,0.5)' : 'rgba(208,65,59,0.5)';
    ctx.setLineDash([6, 4]);
    const lineY = side === 'player' ? a.y : a.y + (yMax - yMin) * s;
    ctx.beginPath();
    ctx.moveTo(VIEW.margin, lineY);
    ctx.lineTo(VIEW.margin + cfg.fieldSize * s, lineY);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // 1 マス（旧マス）ごとの薄い目盛り
  ctx.strokeStyle = 'rgba(0,0,0,0.06)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= cfg.fieldSize; i++) {
    ctx.beginPath();
    ctx.moveTo(VIEW.margin + i * s, VIEW.margin);
    ctx.lineTo(VIEW.margin + i * s, VIEW.margin + cfg.fieldSize * s);
    ctx.moveTo(VIEW.margin, VIEW.margin + i * s);
    ctx.lineTo(VIEW.margin + cfg.fieldSize * s, VIEW.margin + i * s);
    ctx.stroke();
  }
  ctx.strokeStyle = '#555';
  ctx.strokeRect(VIEW.margin, VIEW.margin, cfg.fieldSize * s, cfg.fieldSize * s);
  // 本陣（ゴールの円）。戦場の外にはみ出す部分は描かない
  ctx.save();
  ctx.beginPath();
  ctx.rect(VIEW.margin, VIEW.margin, cfg.fieldSize * s, cfg.fieldSize * s);
  ctx.clip();
  for (const side of ['player', 'enemy'] as Side[]) {
    const c = view.toScreen({ x: cfg.fieldSize / 2, y: side === 'player' ? 0 : cfg.fieldSize });
    ctx.beginPath();
    ctx.arc(c.x, c.y, cfg.goalRadius * s, 0, Math.PI * 2);
    ctx.fillStyle = side === 'player' ? 'rgba(47,111,214,0.25)' : 'rgba(208,65,59,0.25)';
    ctx.fill();
    ctx.strokeStyle = SIDE_COLOR[side];
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.fillStyle = SIDE_COLOR[side];
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('本陣', c.x, side === 'player' ? c.y - 6 : c.y + 16);
  }
  ctx.restore();
}

export interface UnitDrawOpts {
  selected?: boolean;
  invalid?: boolean;
  orderColor?: string;
  /** 割り当てた武将の印（武将名の頭文字） */
  commanderMark?: string;
}

const UNIT_BODY = { halfWidth: 0.78, rear: 0.6, shoulder: 0.42, noseHalfWidth: 0.35, front: 0.94 };

/** 盤面に描かれた部隊本体をタップしたか。座標はマス単位。 */
export function unitBodyContains(cfg: GameConfig, center: Vec, heading: number, point: Vec): boolean {
  const size = cfg.allyCollisionDistance / 2;
  const dx = point.x - center.x, dy = point.y - center.y;
  const forward = (dx * Math.cos(heading) + dy * Math.sin(heading)) / size;
  const lateral = Math.abs(dx * Math.sin(heading) - dy * Math.cos(heading)) / size;
  const halfWidth = forward <= UNIT_BODY.shoulder ? UNIT_BODY.halfWidth : UNIT_BODY.noseHalfWidth;
  return forward >= -UNIT_BODY.rear && forward <= UNIT_BODY.front && lateral <= halfWidth;
}

/** 部隊の向き、兵種、残り兵数と戦闘範囲 */
export function drawUnit(
  ctx: CanvasRenderingContext2D,
  view: View,
  pos: Vec,
  heading: number,
  side: Side,
  type: UnitType,
  strength: number,
  opts: UnitDrawOpts = {},
): void {
  const c = view.toScreen(pos);
  const r = (view.cfg.unitDiameter / 2) * VIEW.scale;
  const body = (view.cfg.allyCollisionDistance / 2) * VIEW.scale;
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.rotate(Math.PI / 2 - heading);
  ctx.beginPath();
  ctx.moveTo(-body * UNIT_BODY.halfWidth, body * UNIT_BODY.rear);
  ctx.lineTo(-body * UNIT_BODY.halfWidth, -body * UNIT_BODY.shoulder);
  ctx.lineTo(-body * UNIT_BODY.noseHalfWidth, -body * UNIT_BODY.shoulder);
  ctx.lineTo(-body * UNIT_BODY.noseHalfWidth, -body * UNIT_BODY.front);
  ctx.lineTo(body * UNIT_BODY.noseHalfWidth, -body * UNIT_BODY.front);
  ctx.lineTo(body * UNIT_BODY.noseHalfWidth, -body * UNIT_BODY.shoulder);
  ctx.lineTo(body * UNIT_BODY.halfWidth, -body * UNIT_BODY.shoulder);
  ctx.lineTo(body * UNIT_BODY.halfWidth, body * UNIT_BODY.rear);
  ctx.closePath();
  ctx.fillStyle = SIDE_COLOR[side];
  ctx.fill();
  ctx.strokeStyle = TYPE_COLOR[type];
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
  if (opts.orderColor) {
    // ルートの色：右上の小さな丸
    ctx.beginPath();
    ctx.arc(c.x + r * 0.75, c.y - r * 0.75, 6, 0, Math.PI * 2);
    ctx.fillStyle = opts.orderColor;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.lineWidth = 1;
  }
  if (opts.commanderMark) {
    // 武将の印：左上の小さな丸に頭文字
    const x = c.x - r * 0.75;
    const y = c.y - r * 0.75;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = COMMANDER_MARK_COLOR;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 9px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(opts.commanderMark, x, y + 0.5);
    ctx.restore();
  }
  if (opts.selected || opts.invalid) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, r + 5, 0, Math.PI * 2);
    ctx.strokeStyle = opts.invalid ? '#e00' : '#111';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.lineWidth = 1;
  }
  ctx.save();
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = SIDE_COLOR[side];
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.textAlign = 'center';
  ctx.font = 'bold 10px sans-serif';
  ctx.strokeText(TYPE_LABEL[type], c.x, c.y);
  ctx.fillText(TYPE_LABEL[type], c.x, c.y);
  ctx.font = '9px sans-serif';
  const count = String(Math.ceil(strength));
  ctx.strokeText(count, c.x, c.y + 9);
  ctx.fillText(count, c.x, c.y + 9);
  ctx.restore();
}

export function drawBattleRipple(ctx: CanvasRenderingContext2D, view: View, ripple: BattleRipple): void {
  const c = view.toScreen(ripple.center);
  const progress = ripple.radius / view.cfg.battleRippleRadius;
  ctx.save();
  ctx.globalAlpha = 0.85 - 0.5 * progress;
  ctx.strokeStyle = ALERT_COLOR;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(c.x, c.y, ripple.radius * VIEW.scale, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

export function drawBattleAlert(ctx: CanvasRenderingContext2D, view: View, pos: Vec): void {
  const c = view.toScreen(pos);
  const radius = 7;
  const offset = (view.cfg.allyCollisionDistance / 2) * VIEW.scale + 1;
  const y = c.y - offset >= radius ? c.y - offset : c.y + offset;
  ctx.save();
  ctx.beginPath();
  ctx.arc(c.x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = ALERT_COLOR;
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 10px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', c.x, y);
  ctx.restore();
}

/** 部隊の索敵・味方の進入制限・戦闘の範囲を描く。 */
export function drawUnitRanges(
  ctx: CanvasRenderingContext2D,
  view: View,
  pos: Vec,
  visibility: FieldLineVisibility,
  engaged = false,
): void {
  const c = view.toScreen(pos);
  function circle(radius: number, color: string, dash: number[] = [], width = 1): void {
    ctx.beginPath();
    ctx.arc(c.x, c.y, radius * VIEW.scale, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.stroke();
  }

  ctx.save();
  if (visibility.sight) circle(view.cfg.sightRadius, SIGHT_RANGE_COLOR, [2, 4]);
  if (visibility.movement) circle(view.cfg.allyCollisionDistance, MOVEMENT_RANGE_COLOR);
  if (visibility.combat) {
    if (engaged) circle(view.cfg.unitDiameter / 2, '#333', [3, 3], 2);
    else circle(view.cfg.unitDiameter / 2, 'rgba(40, 50, 64, 0.26)');
  }
  ctx.restore();
}

/** 部隊の配置位置から各経由点をたどる矢印。 */
export function drawArrow(ctx: CanvasRenderingContext2D, view: View, start: Vec, path: Vec[], color: string, widthScale = 1): void {
  if (path.length === 0) return;
  const origin = view.toScreen(start);
  const points = [origin];
  for (const point of path) {
    const next = view.toScreen(point);
    const previous = points[points.length - 1];
    const distance = Math.hypot(next.x - previous.x, next.y - previous.y);
    if (distance >= 0.01) points.push(next);
  }
  if (points.length < 2) return;

  const end = points[points.length - 1];
  const previous = points[points.length - 2];
  const dx = end.x - previous.x, dy = end.y - previous.y;
  const length = Math.hypot(dx, dy);
  const headDepth = Math.min(1, length / 24);
  const stem = new Path2D();
  stem.moveTo(origin.x, origin.y);
  for (const point of points.slice(1, -1)) stem.lineTo(point.x, point.y);
  // 矢じりの内側まで軸を伸ばし、両者の塗りをつなげる。
  stem.lineTo(end.x - dx * (16 * headDepth / length), end.y - dy * (16 * headDepth / length));

  const rgb = Number.parseInt(color.slice(1), 16);
  const tint = [16, 8, 0].map((shift) => Math.round(255 * 0.83 + ((rgb >> shift) & 255) * 0.17));
  const paint = (paintColor: string, width: number, tip: number, base: number, halfHeight: number) => {
    ctx.strokeStyle = ctx.fillStyle = paintColor;
    ctx.lineWidth = width * widthScale;
    ctx.stroke(stem);
    ctx.beginPath();
    ctx.arc(origin.x, origin.y, ctx.lineWidth / 2, 0, 2 * Math.PI);
    ctx.fill();
    ctx.save();
    ctx.translate(end.x, end.y);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.scale(headDepth, widthScale);
    ctx.beginPath();
    ctx.moveTo(tip, 0);
    ctx.lineTo(base, -halfHeight);
    ctx.lineTo(base, halfHeight);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  paint(color, 11, 0, -20, 11);
  paint(`rgb(${tint.join(', ')})`, 7, -4, -18, 7.6);
  ctx.restore();
}

export function fieldLegend(cfg: GameConfig): string {
  return '<span style="color:#2f6fd6">●</span>プレイヤー　<span style="color:#d0413b">●</span>敵　' +
    '部隊枠の色＝兵種（<span style="color:#c9a000">槍</span>／<span style="color:#3fb26b">騎馬</span>／<span style="color:#a374e0">弓</span>）　' +
    `<span style="color:${SIGHT_RANGE_COLOR}">紫の点線</span>＝索敵範囲（中心から${cfg.sightRadius}マス）　` +
    `<span style="color:${MOVEMENT_RANGE_COLOR}">青緑の円</span>＝味方の部隊中心が入れない範囲　` +
    '灰色の円＝戦闘範囲、黒い点線＝交戦中';
}
