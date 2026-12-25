import type { Objective, Operation } from './operations';
import type { TraitSetup } from './traits';

export type Side = 'player' | 'enemy';
export type UnitType = 'spear' | 'cavalry' | 'archer';
/**
 * 敵発見時の反応：進む／止まる／引く／通り抜ける。
 * 通り抜ける（pass）は、反応する距離の中の敵のうち、経路の進む先をふさぐ敵（そのまま進むと接触する敵）にだけ向かい、ほかの敵は無視して経路を進む
 */
export type Reaction = 'advance' | 'hold' | 'retreat' | 'pass';

export interface Vec {
  x: number;
  y: number;
}

export interface MarchWaypoint extends Vec {
  id?: string;
  name?: string;
  wait?: number;
  next?: MarchStart;
}

export type MarchSignal = ({ kind: 'contact' } | { kind: 'arrival'; waypointId: string }) & {
  allyId: string;
  fallback?: number;
};
export type MarchStart = { kind: 'time'; seconds: number } | MarchSignal;
export type MarchWait =
  | { kind: 'departure' | 'waypoint'; remaining: number }
  | (Pick<MarchSignal, 'allyId'> & (
    { kind: 'contact' } | { kind: 'arrival'; waypointId: string }
  ) & { fallbackRemaining?: number });

/** 部隊の初期設定 */
export interface UnitSetup {
  id: string;
  type: UnitType;
  /** 初期位置（部隊の円の中心） */
  pos: Vec;
  /** 部隊がたどる点列。空なら待機 */
  path: MarchWaypoint[];
  marchStart?: MarchStart;
  reaction: Reaction;
  /** 割り当てた武将。指定すると path・marchStart・reaction の代わりに武将が戦闘中に指示を決める */
  commanderId?: string;
  /** 部隊の個性。指定しない個性は既定の段階になる（src/core/traits.ts） */
  traits?: TraitSetup;
  /** 部隊（武将）の作戦。指定しなければ攻勢（src/core/operations.ts） */
  operation?: Operation;
  /** 攻勢の部隊の目標（敵の本陣の周りの地点）。指定しなければ本陣。守勢・予備・待ち伏せの部隊には効かない（src/core/operations.ts） */
  objective?: Objective;
}

/** 一軍の編制・配置・指示 */
export interface ArmySetup {
  units: UnitSetup[];
}

export interface BattleSetup {
  player: ArmySetup;
  enemy: ArmySetup;
}

export type EndReason = 'goal' | 'annihilation' | 'timeout';
export type Winner = Side | 'draw';

export interface UnitSnapshot {
  id: string;
  side: Side;
  type: UnitType;
  x: number;
  y: number;
  /** 戦場座標での向き（ラジアン） */
  heading: number;
  strength: number;
  engaged: boolean;
  alerted: boolean;
  marchWait?: MarchWait;
}

export interface BattleRipple {
  center: Vec;
  radius: number;
}

export interface Frame {
  time: number;
  units: UnitSnapshot[];
  ripples: BattleRipple[];
}

export interface BattleResult {
  winner: Winner;
  reason: EndReason;
  /** 終了時の経過時間（秒） */
  time: number;
  remaining: Record<Side, number>;
  /** 残存部隊数 */
  survivors: Record<Side, number>;
  /** 再生用のフレーム（ステップごと、先頭は初期状態） */
  frames: Frame[];
}
