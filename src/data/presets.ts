import type { Operation } from '../core/operations';
import type { TraitSetup } from '../core/traits';
import type { ArmySetup, UnitSetup, UnitType, Vec } from '../core/types';
import { GENERAL_ID } from './commanders';

/**
 * 敵プリセット。座標は 10 マスの盤面（PRESET_FIELD_SIZE）の敵側（y が大きい側、配置は y ≥ 7、自陣本陣 (5,10)、狙う本陣 (5,0)）で定義する。
 * 使う盤面へは fitArmy で移し（#203）、プレイヤー側に置く場合は mirrorArmy で上下反転する。
 * 各部隊は武将（src/data/commanders.ts）の判断で動き、動き方の違いは個性で決める。経路は持たない。
 */
export interface Preset {
  id: string;
  name: string;
  description: string;
  army: ArmySetup;
}

const P = (x: number, y: number): Vec => ({ x, y });
/** reaction は型の都合で持つだけで、武将を付けた部隊では使われない */
const u = (id: string, type: UnitType, x: number, y: number, traits?: TraitSetup, operation?: Operation): UnitSetup => ({
  id, type, pos: P(x, y), path: [], reaction: 'advance', commanderId: GENERAL_ID, ...(traits && { traits }), ...(operation && { operation }),
});
/** 作戦「予備」：自陣の本陣の前で守り、攻める部隊がいなくなったら攻めに出る（総攻撃の守りと同じ。#216） */
const RESERVE: Operation = 'reserve';

/** 1. 標準型：槍4・騎馬3・弓3。前の7部隊は敵の本陣へ攻め込み、本陣前の3部隊（作戦：予備）が守る */
const standard: Preset = {
  id: 'standard',
  name: '標準型',
  description: '前衛に槍4、その後ろに騎馬2・弓1の主力7部隊が敵の本陣へ攻め込む。騎馬1・弓2（役割：予備）が本陣前に残って守る。',
  army: {
    units: [
      u('s1', 'spear', 3.5, 7),
      u('s2', 'spear', 4.5, 7),
      u('s3', 'spear', 5.5, 7),
      u('s4', 'spear', 6.5, 7),
      u('c1', 'cavalry', 4, 8),
      u('a1', 'archer', 5, 8),
      u('c2', 'cavalry', 6, 8),
      u('c3', 'cavalry', 5, 9, undefined, RESERVE),
      u('a2', 'archer', 4, 9.5, undefined, RESERVE),
      u('a3', 'archer', 6, 9.5, undefined, RESERVE),
    ],
  },
};

/** 2. 団子型：全10部隊を密集配置し、すべてで敵の本陣へ攻め込む */
const dango: Preset = {
  id: 'dango',
  name: '団子型',
  description: '槍4・騎馬3・弓3（標準型と同じ割り振り）を前から槍・騎馬・弓の3列に詰め、全部隊で敵の本陣へ攻め込む。',
  army: {
    units: [
      u('s1', 'spear', 3.5, 7),
      u('s2', 'spear', 4.5, 7),
      u('s3', 'spear', 5.5, 7),
      u('s4', 'spear', 6.5, 7),
      u('c1', 'cavalry', 4, 8),
      u('c2', 'cavalry', 5, 8),
      u('c3', 'cavalry', 6, 8),
      u('a1', 'archer', 4, 9),
      u('a2', 'archer', 5, 9),
      u('a3', 'archer', 6, 9),
    ],
  },
};

/** 3. 分散型：左・中央・右に分散配置し、全部隊で敵の本陣へ攻め込む（左右の「戦い方：避ける」は、個性とともに削除した。#142） */
const spread: Preset = {
  id: 'spread',
  name: '分散型',
  description:
    '左右に槍・騎馬・弓の3部隊ずつ、中央に槍2・騎馬1・弓1を分けて置き、全部隊で敵の本陣へ攻め込む。',
  army: {
    units: [
      u('l1', 'spear', 0.8, 7),
      u('l2', 'cavalry', 1.8, 7),
      u('l3', 'archer', 1.3, 7.9),
      u('m1', 'spear', 4.5, 7),
      u('m2', 'spear', 5.5, 7),
      u('m3', 'cavalry', 4.5, 8),
      u('m4', 'archer', 5.5, 8),
      u('r1', 'spear', 9.2, 7),
      u('r2', 'cavalry', 8.2, 7),
      u('r3', 'archer', 8.7, 7.9),
    ],
  },
};

export const PRESETS: Preset[] = [standard, dango, spread];

export function getPreset(id: string): Preset {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown preset: ${id}`);
  return p;
}

/** プリセットの座標を書いた盤面の一辺（#203 で盤面を 15 マスにする前の広さ） */
export const PRESET_FIELD_SIZE = 10;

/**
 * 一辺 from の盤面の位置 p を、一辺 to の盤面へ移す（#203。docs/decisions/0030-field-size.md）。
 * 横は盤面の幅に合わせて広げ（中央は中央に、端は端に）、縦は近いほうの端（自陣の端）からの距離を保つ
 * （配置できる深さは盤面の広さによらないので、配置できる範囲にいた部隊は、移したあとも範囲に入る）。
 * 盤面のちょうど半分の高さは、下（y = 0）の側として扱う
 */
export function fitPos(p: Vec, from: number, to: number): Vec {
  return { x: (p.x * to) / from, y: p.y > from / 2 ? p.y + (to - from) : p.y };
}

/** 軍 army の部隊の位置（と経路）を、一辺 from の盤面から一辺 to の盤面へ移す（fitPos） */
export function fitArmy(army: ArmySetup, from: number, to: number): ArmySetup {
  if (from === to) return army;
  const f = (p: Vec): Vec => fitPos(p, from, to);
  return {
    units: army.units.map((u) => ({ ...u, pos: f(u.pos), path: u.path.map((point) => ({ ...point, ...f(point) })) })),
  };
}

/** 上下反転（x はそのまま、y → fieldSize − y）。敵側の定義をプレイヤー側に置くときに使う */
export function mirrorArmy(army: ArmySetup, fieldSize = PRESET_FIELD_SIZE): ArmySetup {
  const m = (p: Vec): Vec => ({ x: p.x, y: fieldSize - p.y });
  return {
    units: army.units.map((u) => ({ ...u, pos: m(u.pos), path: u.path.map((point) => ({ ...point, ...m(point) })) })),
  };
}
