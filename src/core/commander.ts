import { DEFAULT_CONFIG, EPS, type DamageMode, type GameConfig } from './config';
import { dist } from './geometry';
import { DEFAULT_OBJECTIVE, DEFAULT_OPERATION, type Objective, type Operation } from './operations';
import type { Traits } from './traits';
import type { Reaction, Side, UnitType, Vec } from './types';

/**
 * 武将が戦いの先を見積もるための、戦闘の決まり（シミュレーションの設定と同じ値。武将の側に書き写さない。#138）
 */
export interface CombatRules {
  /** 正面を向いて交戦している部隊が、相性が同じ敵に与えるダメージ（毎秒） */
  damagePerSec: number;
  /** 相性が有利なときにダメージに掛ける倍率（不利なら逆数） */
  advantageMultiplier: number;
  /** 部隊の速さ（マス毎秒） */
  speed: number;
  /** 接敵する、中心どうしの距離（マス） */
  contactDistance: number;
  /** 移動の向きを変える速さ（ラジアン毎秒） */
  turnSpeed: number;
  /** 'all' は交戦している敵の全員に、'single' は 1 部隊だけにダメージを与える */
  damageMode: DamageMode;
  /** 角度別ダメージの倍率（側面・背面。正面は 1。#167）。指定がなければ、どの向きでも 1 とみなす */
  angleDamage?: Readonly<{ side: number; rear: number }>;
  /** 本陣の半径（マス）。部隊の中心がこの距離以内に入ると本陣に着く。指定がなければ 0 とみなす（#176） */
  goalRadius?: number;
}

/** 設定から、武将に渡す戦闘の決まりを作る */
export function combatRulesOf(cfg: GameConfig): CombatRules {
  return {
    damagePerSec: cfg.baseDamagePerSec,
    advantageMultiplier: cfg.advantageMultiplier,
    speed: cfg.speed,
    contactDistance: cfg.unitDiameter,
    turnSpeed: cfg.moveTurnSpeed,
    damageMode: cfg.damageMode,
    angleDamage: cfg.angleDamage,
    goalRadius: cfg.goalRadius,
  };
}

/** 武将が見る部隊の様子（読み取り専用） */
export interface UnitView {
  /** シミュレーション内の部隊 ID（イベントやフレームと同じ） */
  id: string;
  side: Side;
  type: UnitType;
  pos: Vec;
  heading: number;
  strength: number;
  /** いま接敵しているか */
  engaged: boolean;
  /** 開戦から一度でも接敵したか */
  contacted: boolean;
  /** 経路を進んでいるか（経路の残りがある）。見て分かる動きなので、敵の部隊にも見せる。指定がなければ進んでいるとみなす */
  moving?: boolean;
  /** 味方の部隊だけ：部隊の個性（敵の部隊では見せない） */
  traits?: Traits;
  /** 味方の部隊だけ：部隊の作戦（敵の部隊では見せない） */
  operation?: Operation;
  /** 味方の部隊だけ：いま出ている指示の、武将が選んだ狙いの id */
  aim?: string;
  /** 味方の部隊だけ：いま出ている指示が敵へ向かう指示（attack）なら、その敵の id */
  target?: string;
}

/**
 * 武将が判断に使う戦場の様子。
 * 座標と向きは、どちらの軍の武将にも「自軍の本陣が下（y = 0）、敵の本陣が上（y = fieldSize）」になるように見せる。
 * 敵側の武将には盤面を上下反転して見せ、返した経路も反転して戻す。上下反転した部隊には同じ数値が渡るので、
 * 武将はどちらの軍に付いても同じように書けて、上下反転した対戦で両軍の判断が正確に一致する。
 * 柵などの地形は、ここに項目を足して武将に渡す（武将の作りを変えずに済むようにする）。
 */
export interface BattlefieldView {
  time: number;
  fieldSize: number;
  /** 反応する距離（全部隊で同じ。src/core/config.ts の reactionRadius） */
  reactionRadius: number;
  self: UnitView;
  /** 自分以外の生き残っている味方（味方の様子は、索敵範囲の外でも伝令で分かる） */
  allies: UnitView[];
  /** 生き残っている敵のうち、自分の索敵範囲（sightRange）で見えている敵。見えていない敵は渡さない（#125） */
  enemies: UnitView[];
  /** 守る本陣 */
  ownGoal: Vec;
  /** 自分の部隊の持ち場：置いた位置（守備の部隊が待つ・戻る地点。#206） */
  post: Vec;
  /** 狙う本陣 */
  enemyGoal: Vec;
  /** 自分の部隊にいま出ている指示の狙い（開戦時の判断ではまだない） */
  currentIntent?: OrderIntent;
  /** 自分の部隊にいま出ている指示の、武将が選んだ狙いの id（開戦時の判断や、狙いのない指示ではない） */
  currentAim?: string;
  /** 自分の部隊の個性（指定のない個性は既定の段階） */
  traits: Traits;
  /** 自分の部隊の作戦（指定がなければ攻勢） */
  operation: Operation;
  /** 自分の部隊が、攻めに出る前の待ち伏せの部隊か（operation は守勢で渡す。#221） */
  ambush: boolean;
  /** 自分の部隊の目標（指定がなければ本陣。地点は src/core/operations.ts の objectivePoint） */
  objective: Objective;
  /** 自分の部隊が、目標の地点に一度でも着いたか（地点から OBJECTIVE_REACH 以内に入ったか。着いたあとは敵の本陣へ向かう） */
  objectiveReached: boolean;
  /** 個性「索敵」の段階に応じた索敵範囲（マス）。部隊の中心から、この距離以内の敵が見えている */
  sightRange: number;
  /** 戦いの先を見積もるための、戦闘の決まり（#138） */
  combat: CombatRules;
}

/** 武将の狙い。指示を変えたかどうかの判定と、履歴の表示に使う（戦闘イベントの move の地点は盤面の座標に直して残す） */
/**
 * 指示に添える、武将が次の判断で使う覚え書き：見ている敵の id と、指示を決めたときのその敵の位置（敵が動いたかを確かめる）。
 * シミュレーションは使わない（同じ指示かの比べ方 sameIntent にも入れない。誘い出し。PR #171 のレビュー）
 */
export interface IntentWatch {
  id: string;
  at: Vec;
}

export type OrderIntent =
  /**
   * その場で待つ。point は、待っている間も覚えておく向かう先（待ち終えたら向かう地点。武将が次の判断で使う）。
   * face は、待っている間に向きだけを変えて向く敵の id（守勢の部隊が、見えた敵へ先に向く。#135）。
   * front は、向く敵がいないときに、前（敵の本陣のある側。盤面の縦の向き）へ向きだけを変える（守備の部隊が前を向いて待つ。#206）
   */
  | { kind: 'hold'; point?: Vec; face?: string; front?: true; watch?: IntentWatch }
  | { kind: 'goal' }
  | { kind: 'attack'; target: string }
  | { kind: 'move'; point: Vec; watch?: IntentWatch }
  /**
   * 後退：向く敵（face）の方へ向いたまま、向きを変えずに point へ下がる。速さは前進の GameConfig.backstepSpeedRatio 倍（#163）。
   * 経路（path）には point を入れる。下がる途中は、反応による追いかけをせず、接敵したら止まって戦う。
   * face の代わりに front なら、前（敵の本陣のある側）を向いたまま下がる（守備の部隊が持ち場へ戻る。#206）
   */
  | { kind: 'backstep'; point: Vec; face?: string; front?: true; watch?: IntentWatch };

/** 武将が部隊に出す指示 */
export interface UnitOrder {
  /** 武将が選んだ狙い（何を目指してこの指示を出したか）の id。履歴の表示に使う（狙いの一覧は src/data/aims.ts） */
  aim?: string;
  intent: OrderIntent;
  /** 向かう地点の列。空ならその場にとどまる */
  path: Vec[];
  /** 敵を見つけたときの反応 */
  reaction: Reaction;
}

/**
 * 武将。戦場の様子を受け取り、部隊への指示を返す。
 * 返さなければ前の指示を続ける。同じ入力には同じ指示を返すこと（乱数を使わない）。
 */
export interface Commander {
  id: string;
  name: string;
  description: string;
  /** 狙いの候補の id と、同じ点数のときの優先順（前ほど優先）。狙いの一覧は src/data/aims.ts */
  aims?: readonly string[];
  decide(view: BattlefieldView): UnitOrder | undefined;
}

export function battlefieldViewFor(
  self: UnitView,
  units: readonly UnitView[],
  context: Pick<BattlefieldView, 'time' | 'fieldSize' | 'reactionRadius' | 'currentIntent' | 'currentAim' | 'traits' | 'sightRange'>
    & Partial<Pick<BattlefieldView, 'operation' | 'ambush' | 'objective' | 'objectiveReached' | 'combat' | 'post'>> & { goals: Record<Side, Vec> },
): BattlefieldView {
  const enemySide: Side = self.side === 'player' ? 'enemy' : 'player';
  return {
    time: context.time,
    fieldSize: context.fieldSize,
    reactionRadius: context.reactionRadius,
    self,
    allies: units.filter((unit) => unit.side === self.side && unit.id !== self.id),
    enemies: units.filter((unit) => unit.side === enemySide && dist(self.pos, unit.pos) <= context.sightRange + EPS),
    ownGoal: context.goals[self.side],
    // 指定がなければ、今いる位置を持ち場にする（その場で待つ）
    post: context.post ?? self.pos,
    enemyGoal: context.goals[enemySide],
    traits: context.traits,
    // 作戦を指定しなければ攻勢（UnitSetup と同じ）
    operation: context.operation ?? DEFAULT_OPERATION,
    ambush: context.ambush ?? false,
    objective: context.objective ?? DEFAULT_OBJECTIVE,
    objectiveReached: context.objectiveReached ?? false,
    sightRange: context.sightRange,
    // 指定がなければ、既定の設定の決まり
    combat: context.combat ?? combatRulesOf(DEFAULT_CONFIG),
    ...(context.currentIntent && { currentIntent: context.currentIntent }),
    ...(context.currentAim !== undefined && { currentAim: context.currentAim }),
  };
}

/** 最も近い部隊。同じ距離なら先に並んでいる部隊 */
export function nearestUnit(from: Vec, units: readonly UnitView[]): UnitView | undefined {
  let best: UnitView | undefined;
  let bestDistance = Infinity;
  for (const unit of units) {
    const distance = dist(from, unit.pos);
    if (distance < bestDistance) {
      best = unit;
      bestDistance = distance;
    }
  }
  return best;
}

export function sameIntent(a: OrderIntent | undefined, b: OrderIntent): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === 'attack') return a.target === (b as typeof a).target;
  if ((a.kind === 'hold' || a.kind === 'backstep') && (a.face !== (b as typeof a).face || a.front !== (b as typeof a).front)) return false;
  if (a.kind === 'move' || a.kind === 'hold' || a.kind === 'backstep') {
    const p = a.point;
    const q = (b as typeof a).point;
    return p === undefined || q === undefined ? p === q : p.x === q.x && p.y === q.y;
  }
  return true;
}
