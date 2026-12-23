import type { TraitLevel } from './traits';

/**
 * ゲームの数値設定。すべて仮置き（バランス調整前）。
 * 数値はここに集約し、コード中に直接書かないこと。
 */

/** 攻撃する側が、接敵中の敵へどうダメージを配るか：接敵中の敵に等分する／接敵中の全員へ同じ強さで与える／1 部隊だけに与える（docs/decisions/0033-split-damage.md） */
export type DamageMode = 'split' | 'all' | 'single';

export interface GameConfig {
  /** 戦場の一辺（旧マス = 1） */
  fieldSize: number;
  /** 部隊の初期兵数 */
  unitStrength: number;
  /** 片側の部隊数 */
  unitsPerSide: number;
  /** 移動速度（毎秒） */
  speed: number;
  /** 接敵時の旋回速度（ラジアン毎秒） */
  combatTurnSpeed: number;
  /** 移動の向きを変えるときの旋回速度（ラジアン毎秒）。既定は接敵時と同じ */
  moveTurnSpeed: number;
  /** 後退（向きを変えずに下がる指示。#163）の速さの、移動速度に対する割合。全部隊で同じ */
  backstepSpeedRatio: number;
  /**
   * 反応する距離（中心間距離）。この距離に入った敵に、部隊が反応する（戦う・通り抜ける・引く）。全部隊で同じ。
   * 武将が見渡せる範囲（索敵範囲）とは別（索敵範囲は sightRange。#125）
   */
  reactionRadius: number;
  /**
   * 「引く」反応の部隊が、狙っている敵を見失ったとみなすまでの、反応する距離に足す距離（境目で見つける・見失うを繰り返さないため）。
   * 全部隊で同じ（段階ごとに決めていた個性「慎重さ」は削除した。値は前の既定の段階「ふつう」のもの。#142）
   */
  retreatReleaseMargin: number;
  /**
   * 個性「索敵」の段階ごとの、索敵範囲（部隊の中心から、武将に見えている敵までの距離）。
   * 武将は、索敵範囲で見えている敵に対してだけ考えて動く（狙いを選び、進む道を決める。#125）
   */
  sightRange: Readonly<Record<TraitLevel<'sight'>, number>>;
  /** 接敵地点から広がる狼煙の最大半径。0なら無効 */
  battleRippleRadius: number;
  /** 狼煙の波紋が広がる速さ（マス毎秒） */
  battleRippleSpeed: number;
  /** 波紋が届いてから危機を感知している時間（秒） */
  battleAlertDuration: number;
  /** 接敵する中心間距離（戦闘範囲の円の直径） */
  unitDiameter: number;
  /** 味方同士の戦闘中の移動を制限する中心間距離 */
  allyCollisionDistance: number;
  /** 戦闘の基本の減り（攻撃する 1 部隊につき毎秒。'split' では、接敵中の敵の数で分ける） */
  baseDamagePerSec: number;
  /** 三すくみ倍率（有利側 ×m、不利側 ×1/m） */
  advantageMultiplier: number;
  /**
   * 角度別ダメージの倍率（#167）。攻撃を受ける部隊の向きを 0°、真後ろを 180° として、攻撃する部隊がいる向きの角度で決まる。
   * 45° 以下は正面（1 倍）、135° 以上は背面（rear）、そのあいだは側面（side）。兵種の倍率に掛ける
   */
  angleDamage: Readonly<{ side: number; rear: number }>;
  /** 制限時間（秒） */
  timeLimit: number;
  /** 本陣ゴールの半径 */
  goalRadius: number;
  /** 配置可能範囲の深さ（自陣の端から） */
  deployDepth: number;
  /** シミュレーションの固定タイムステップ（秒） */
  dt: number;
  /** ダメージ方式：'split' = 接敵中の敵に分ける、'all' = 接敵中の全員へ、'single' = 1 部隊だけへ */
  damageMode: DamageMode;
  /** 武将が指示を決め直す間隔（秒）。接敵・撃破が起きたステップでも決め直す */
  commanderDecisionInterval: number;
}

const DEFAULT_MOVE_SPEED = 0.8;
const TURN_PER_TILE = Math.PI / 2;

export const DEFAULT_CONFIG: Readonly<GameConfig> = Object.freeze({
  fieldSize: 15,
  unitStrength: 1000,
  unitsPerSide: 10,
  speed: DEFAULT_MOVE_SPEED,
  combatTurnSpeed: DEFAULT_MOVE_SPEED * TURN_PER_TILE,
  moveTurnSpeed: DEFAULT_MOVE_SPEED * TURN_PER_TILE,
  backstepSpeedRatio: 0.7,
  reactionRadius: 1.5,
  retreatReleaseMargin: 1,
  sightRange: Object.freeze({ r1: 3, r2: 3.5, r3: 4, r4: 4.5, r5: 5 }),
  battleRippleRadius: 2.5,
  battleRippleSpeed: 4,
  battleAlertDuration: 2,
  unitDiameter: 1,
  allyCollisionDistance: 0.6,
  baseDamagePerSec: 100,
  advantageMultiplier: 1.5,
  angleDamage: Object.freeze({ side: 1.15, rear: 1.3 }),
  timeLimit: 120,
  goalRadius: 1,
  deployDepth: 3,
  dt: 0.05,
  damageMode: 'split',
  commanderDecisionInterval: 0.5,
});

export function makeConfig(overrides: Partial<GameConfig> = {}): GameConfig {
  const combatTurnSpeed = overrides.combatTurnSpeed ?? (overrides.speed ?? DEFAULT_CONFIG.speed) * TURN_PER_TILE;
  return {
    ...DEFAULT_CONFIG,
    ...overrides,
    combatTurnSpeed,
    moveTurnSpeed: overrides.moveTurnSpeed ?? combatTurnSpeed,
  };
}

/** 浮動小数の比較用の許容誤差（ゲームルールの数値ではない） */
export const EPS = 1e-6;
