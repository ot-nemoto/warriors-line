import type { ArmySetup, UnitSetup, UnitType, Vec } from '../core/types';

/**
 * 敵プリセット。座標は敵側（y が大きい側、配置は y ≥ 7、自陣本陣 (5,10)、狙う本陣 (5,0)）で定義する。
 * プレイヤー側に置く場合は mirrorArmy で上下反転する。
 * 各部隊は武将（src/data/commanders.ts）の判断で動く。経路は持たない。
 */
export interface Preset {
  id: string;
  name: string;
  description: string;
  army: ArmySetup;
}

const P = (x: number, y: number): Vec => ({ x, y });
/** reaction は型の都合で持つだけで、武将を付けた部隊では使われない */
const u = (id: string, type: UnitType, x: number, y: number, commanderId: string): UnitSetup => ({
  id, type, pos: P(x, y), path: [], reaction: 'advance', commanderId,
});

/** 1. 標準型：槍4・騎馬3・弓3。前の7部隊は突撃型で攻め、本陣前の3部隊は守将型で守る */
const standard: Preset = {
  id: 'standard',
  name: '標準型',
  description: '前衛に槍4、その後ろに騎馬2・弓1の主力7部隊（突撃型）が敵を求めて攻める。騎馬1・弓2（守将型）が本陣前に残って守る。',
  army: {
    units: [
      u('s1', 'spear', 3.5, 7, 'charger'),
      u('s2', 'spear', 4.5, 7, 'charger'),
      u('s3', 'spear', 5.5, 7, 'charger'),
      u('s4', 'spear', 6.5, 7, 'charger'),
      u('c1', 'cavalry', 4, 8, 'charger'),
      u('a1', 'archer', 5, 8, 'charger'),
      u('c2', 'cavalry', 6, 8, 'charger'),
      u('c3', 'cavalry', 5, 9, 'guard'),
      u('a2', 'archer', 4, 9.5, 'guard'),
      u('a3', 'archer', 6, 9.5, 'guard'),
    ],
  },
};

/** 2. 団子型：全10部隊を密集配置し、すべて突撃型で攻める */
const dango: Preset = {
  id: 'dango',
  name: '団子型',
  description: '槍4・騎馬3・弓3（標準型と同じ割り振り）を前から槍・騎馬・弓の3列に詰め、全部隊（突撃型）で攻める。',
  army: {
    units: [
      u('s1', 'spear', 3.5, 7, 'charger'),
      u('s2', 'spear', 4.5, 7, 'charger'),
      u('s3', 'spear', 5.5, 7, 'charger'),
      u('s4', 'spear', 6.5, 7, 'charger'),
      u('c1', 'cavalry', 4, 8, 'charger'),
      u('c2', 'cavalry', 5, 8, 'charger'),
      u('c3', 'cavalry', 6, 8, 'charger'),
      u('a1', 'archer', 4, 9, 'charger'),
      u('a2', 'archer', 5, 9, 'charger'),
      u('a3', 'archer', 6, 9, 'charger'),
    ],
  },
};

/** 3. 分散型：左・中央・右に分散配置し、左右は本陣狙い型、中央は突撃型 */
const spread: Preset = {
  id: 'spread',
  name: '分散型',
  description:
    '左右に槍・騎馬・弓の3部隊ずつ（本陣狙い型）、中央に槍2・騎馬1・弓1（突撃型）。中央は敵を求めて攻め、左右は戦場の端を進んで横から本陣を狙う。',
  army: {
    units: [
      u('l1', 'spear', 0.8, 7, 'raider'),
      u('l2', 'cavalry', 1.8, 7, 'raider'),
      u('l3', 'archer', 1.3, 7.9, 'raider'),
      u('m1', 'spear', 4.5, 7, 'charger'),
      u('m2', 'spear', 5.5, 7, 'charger'),
      u('m3', 'cavalry', 4.5, 8, 'charger'),
      u('m4', 'archer', 5.5, 8, 'charger'),
      u('r1', 'spear', 9.2, 7, 'raider'),
      u('r2', 'cavalry', 8.2, 7, 'raider'),
      u('r3', 'archer', 8.7, 7.9, 'raider'),
    ],
  },
};

export const PRESETS: Preset[] = [standard, dango, spread];

export function getPreset(id: string): Preset {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown preset: ${id}`);
  return p;
}

/** 上下反転（x はそのまま、y → fieldSize − y）。敵側の定義をプレイヤー側に置くときに使う */
export function mirrorArmy(army: ArmySetup, fieldSize = 10): ArmySetup {
  const m = (p: Vec): Vec => ({ x: p.x, y: fieldSize - p.y });
  return {
    units: army.units.map((u) => ({ ...u, pos: m(u.pos), path: u.path.map((point) => ({ ...point, ...m(point) })) })),
  };
}
