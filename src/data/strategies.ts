import { DEFAULT_OBJECTIVE, DEFAULT_OPERATION, type Objective, type Operation } from '../core/operations';
import type { ArmySetup, Side, UnitSetup } from '../core/types';

/**
 * 作戦（#200。docs/decisions/0031-strategies.md）。軍全体で選び、配置の場所に応じて各部隊に役割（#199）を入れるプリセット。
 * 作戦は役割（作戦 operation・目標 objective）だけを入れ、部隊の位置・兵種・個性は変えない。
 * 個性を外して考えた、どう攻めて勝つかの型（#198）。勝ち筋は、本陣到達・全滅・時間切れの判定のどれか。
 */
export type StrategyId = 'allOut' | 'centralBreak' | 'doubleEnvelopment' | 'flankBreak' | 'totalDefense' | 'ambush';

export interface StrategyDefinition {
  name: string;
  /** 勝ち筋（どうやって勝つか） */
  victory: string;
  description: string;
  /** 守りの数を使うか（専守防衛は、守りの数によらず全員が守備） */
  usesGuards: boolean;
}

export const STRATEGIES: Readonly<Record<StrategyId, StrategyDefinition>> = Object.freeze({
  allOut: {
    name: '総攻撃',
    victory: '本陣到達',
    description: '守り以外の全部隊が、正面から敵の本陣を目指す。数で押し切り、1 部隊でも敵の本陣に着けば勝つ。守りは予備で、攻める部隊が全部倒れて敵も見えなくなったら、残った全員で敵の本陣へ攻めに出る。',
    usesGuards: true,
  },
  centralBreak: {
    name: '中央突破',
    victory: '本陣到達',
    description: '守り以外の全部隊が、正面から敵の本陣へ最短で急ぐ。先頭の部隊が敵を止めているあいだに、後ろの部隊が脇をすり抜けて敵の本陣に入る（部隊は動かさないので、中央にまとめた配置で使う）。',
    usesGuards: true,
  },
  doubleEnvelopment: {
    name: '両翼包囲',
    victory: '本陣到達',
    description: '左右の端の 2 部隊ずつが、敵の本陣の左右を回り込み、残りは正面から敵の本陣を目指す。正面で敵を引きつけているあいだに、横から敵の本陣に入る。',
    usesGuards: true,
  },
  flankBreak: {
    name: '迂回突破',
    victory: '本陣到達',
    description: '片側の端の 2 部隊が、敵の本陣の横を回り込み、残りの本隊は正面から敵の本陣を目指す。回る側は、攻める部隊が盤面の左寄りなら左、右寄りなら右。',
    usesGuards: true,
  },
  totalDefense: {
    name: '専守防衛',
    victory: '時間切れの判定',
    description: '全部隊が守備になり、自軍の本陣の前で迎え撃つ。敵を本陣に入れずに削り、時間切れのときに残りの兵が多いほうで勝つ（部隊は動かさないので、本陣の前にまとめた配置で使う。左右に散った配置では、本陣の前が薄くなり、敵に入られやすい）。',
    usesGuards: false,
  },
  ambush: {
    name: '待ち伏せ',
    victory: '全滅',
    description: '守り以外の全部隊が、置いた位置で敵を待つ。本陣の前に入ってきた敵にまとまって攻めかかって倒し、攻めが止んだら全員で反撃に出る。敵が攻めてこなければ、しばらく待ってから自分から攻める（部隊は動かさないので、本陣の前にまとめた配置で使う。左右に散った配置では、本陣の前が薄くなり、敵に入られやすい）。',
    usesGuards: true,
  },
});

/** 作戦の一覧（定義の順） */
export const STRATEGY_IDS = Object.freeze(Object.keys(STRATEGIES) as StrategyId[]);

/** 守りの数（自軍の本陣に近い順に守備にする部隊の数）の範囲と、選んでいないときの数 */
export const MAX_GUARDS = 5;
export const DEFAULT_GUARDS = 3;

/** 回り込む部隊の数（両翼包囲は左右それぞれ、迂回突破は片側） */
const FLANK_UNITS = 2;

/**
 * 軍の作戦の選択。custom は、作戦を入れたあとに、部隊の役割か目標を個別に変えたか（画面では「カスタム（元：<作戦名>）」と出す）
 */
export interface ArmyStrategy {
  id: StrategyId;
  guards: number;
  custom?: boolean;
}

/** 作戦の指定 value が今ある作戦か */
export function isStrategyId(value: unknown): value is StrategyId {
  return typeof value === 'string' && Object.hasOwn(STRATEGIES, value);
}

/** 守りの数を 0〜MAX_GUARDS の整数にそろえる（数でなければ既定の数） */
export function clampGuards(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 0), MAX_GUARDS) : DEFAULT_GUARDS;
}

/** 部隊に入れる役割（作戦・目標）。正面・本陣は既定なので、どちらも持たない */
interface RoleAssignment {
  operation: Operation;
  objective: Objective;
}

const FRONTAL: RoleAssignment = { operation: 'offense', objective: 'base' };
const GUARD: RoleAssignment = { operation: 'defense', objective: 'base' };
const RESERVE: RoleAssignment = { operation: 'reserve', objective: 'base' };
const AMBUSH: RoleAssignment = { operation: 'ambush', objective: 'base' };

/**
 * 作戦 strategy で、軍 side（盤面の一辺 fieldSize）の部隊に入れる役割（部隊と同じ順）。
 * - 自軍の本陣に近い順に、守りの数だけ守備にする（専守防衛は全員。総攻撃は、守備の代わりに予備。#216）
 * - 残りの攻める部隊を、横の位置の小さい順（画面の左から）に並べ、端から何部隊目かで左右を決める
 *   （盤面を 3 等分すると、中央にまとめた配置で左右が空になるため）
 * - 回り込む部隊を取ると正面が残らないときは、正面が 1 部隊は残るように減らす
 * 左右は、どちらの軍でも画面の左右（目標の本陣左・右と同じ。#148）
 */
export function strategyRoles(units: readonly UnitSetup[], side: Side, strategy: Pick<ArmyStrategy, 'id' | 'guards'>, fieldSize: number): RoleAssignment[] {
  const roles: RoleAssignment[] = units.map(() => FRONTAL);
  const ownBase = { x: fieldSize / 2, y: side === 'player' ? 0 : fieldSize };
  const order = units.map((unit, index) => ({ unit, index }));
  const byBase = [...order].sort((a, b) =>
    Math.hypot(a.unit.pos.x - ownBase.x, a.unit.pos.y - ownBase.y) - Math.hypot(b.unit.pos.x - ownBase.x, b.unit.pos.y - ownBase.y) ||
    a.unit.pos.x - b.unit.pos.x || a.index - b.index);
  const guards = STRATEGIES[strategy.id].usesGuards ? Math.min(clampGuards(strategy.guards), units.length) : units.length;
  for (const { index } of byBase.slice(0, guards)) roles[index] = strategy.id === 'allOut' ? RESERVE : GUARD;
  const attackers = byBase.slice(guards).sort((a, b) => a.unit.pos.x - b.unit.pos.x || a.index - b.index);
  const flank = (list: typeof attackers, objective: Objective) => {
    for (const { index } of list) roles[index] = { operation: 'offense', objective };
  };
  switch (strategy.id) {
    case 'centralBreak':
      flank(attackers, 'slip');
      break;
    case 'doubleEnvelopment': {
      // 左右に同じ数ずつ回し、正面に 1 部隊は残す
      const each = Math.max(Math.min(FLANK_UNITS, Math.floor((attackers.length - 1) / 2)), 0);
      if (each > 0) {
        flank(attackers.slice(0, each), 'left');
        flank(attackers.slice(-each), 'right');
      }
      break;
    }
    case 'flankBreak': {
      const count = Math.max(Math.min(FLANK_UNITS, attackers.length - 1), 0);
      if (count > 0) {
        const meanX = attackers.reduce((sum, { unit }) => sum + unit.pos.x, 0) / attackers.length;
        // 役割「迂回」の既定（部隊が右半分なら本陣右。#199）にそろえる
        if (meanX <= fieldSize / 2) flank(attackers.slice(0, count), 'left');
        else flank(attackers.slice(-count), 'right');
      }
      break;
    }
    case 'ambush':
      for (const { index } of attackers) roles[index] = AMBUSH;
      break;
    default:
      break;
  }
  return roles;
}

/** 部隊 unit の役割を role にする（既定の作戦・目標は持たない） */
function setRole(unit: UnitSetup, role: RoleAssignment): void {
  if (role.operation === DEFAULT_OPERATION) delete unit.operation;
  else unit.operation = role.operation;
  if (role.operation !== DEFAULT_OPERATION || role.objective === DEFAULT_OBJECTIVE) delete unit.objective;
  else unit.objective = role.objective;
}

/** 軍 army の部隊に、作戦 strategy の役割を入れる（部隊を書き換える） */
export function applyStrategy(army: ArmySetup, side: Side, strategy: Pick<ArmyStrategy, 'id' | 'guards'>, fieldSize: number): void {
  strategyRoles(army.units, side, strategy, fieldSize).forEach((role, i) => setRole(army.units[i], role));
}

/**
 * プリセットの軍 army を表す作戦：総攻撃と、予備の部隊の数を守りの数にしたもの（どのプリセットも、予備の部隊は自軍の本陣に近い部隊）
 */
export function presetStrategy(army: ArmySetup): ArmyStrategy {
  return { id: 'allOut', guards: Math.min(army.units.filter((unit) => unit.operation === 'reserve').length, MAX_GUARDS) };
}

/** 作戦の表示名。カスタムなら「カスタム（元：<作戦名>）」、作戦がなければ「なし（部隊ごと）」 */
export function strategyLabel(strategy: ArmyStrategy | undefined): string {
  if (!strategy) return 'なし（部隊ごと）';
  return strategy.custom ? `カスタム（元：${STRATEGIES[strategy.id].name}）` : STRATEGIES[strategy.id].name;
}
