import { DEFAULT_CONFIG } from './config';
import type { Vec } from './types';

/**
 * 作戦。軍として、各武将（部隊）に「攻勢」か「守勢」かを指定する（#126）。
 * 個性（部隊の動き方の癖）とは別で、武将が何のために動くか（敵の本陣を目指すか、自軍の本陣を守るか）を決める。
 * 個性「迎撃」は、守勢の武将が、いつ迎え撃ちに出るかを決める（docs/decisions/0014-operations.md）。
 * 予備（reserve。#216）は、攻めに出るまで守勢として動き、出たあとは攻勢・すり抜けとして動く。武将に渡すのは攻勢か守勢だけ（src/core/simulation.ts）。
 * 待ち伏せ（ambush。#221）も同じで、攻めに出るまでは守勢（待ち伏せの範囲に見えた敵へ攻めかかる）、出たあとは攻勢・本陣として動く。
 */
export type Operation = 'offense' | 'defense' | 'reserve' | 'ambush';

export interface OperationDefinition {
  name: string;
  description: string;
}

/** 予備の部隊が攻めに出るまで、残った自軍のだれにも敵が見えない時間が続く長さ（秒）。1〜10 秒で、総攻撃の勝ち数はほとんど変わらない（#216） */
export const RESERVE_WAIT = 3;

/** 予備の部隊が攻めに出るときの目標（#212 の「すり抜け」） */
export const RESERVE_OBJECTIVE = 'slip' satisfies Objective;

/** 予備の決まり（説明の文言に使う） */
const RESERVE_RULE = `自軍の攻める部隊（正面・迂回）が全部倒れ、残った自軍のだれにも敵が見えないまま ${RESERVE_WAIT} 秒たつと、攻めに出て、すり抜けで敵の本陣へ向かう（守りには戻らない）。初めから攻める部隊がいなければ、攻めに出ない。`;

/** 待ち伏せの範囲：自軍の本陣から前（敵の本陣の側）へ AMBUSH_FRONT マスの地点を中心に、AMBUSH_RANGE マス以内（#221。docs/decisions/0036-ambush.md） */
export const AMBUSH_FRONT = 4;
export const AMBUSH_RANGE = 4;

/** 待ち伏せの部隊が反撃に出るまで、待ち伏せの部隊のどれからも AMBUSH_CLEAR マス以内に敵がいない時間が続く長さ（秒） */
export const AMBUSH_WAIT = 3;
export const AMBUSH_CLEAR = 4;

/** 待ち伏せの部隊がどれも一度も戦わなければ、自分から攻めに出る時刻（秒） */
export const AMBUSH_LIMIT = 30;

/** 待ち伏せの部隊が攻めに出るときの目標。すり抜けでも勝ち数はほぼ同じで、本陣のほうが、敵を倒して（全滅で）勝つことが多い（#221） */
export const AMBUSH_OBJECTIVE = 'base' satisfies Objective;

/** 待ち伏せの決まり（説明の文言に使う） */
const AMBUSH_RULE = `自軍の本陣の前（${AMBUSH_FRONT} マス前の地点から ${AMBUSH_RANGE} マス以内）に敵が見えたら、その中の一番近い敵へ攻めかかる。待ち伏せの部隊のどれかが一度戦ったあと、残った待ち伏せの部隊の近く（${AMBUSH_CLEAR} マス以内）に敵がいないまま ${AMBUSH_WAIT} 秒たつと、反撃に出て、正面から敵の本陣へ向かう（待ち伏せには戻らない）。${AMBUSH_LIMIT} 秒たっても待ち伏せの部隊がどれも戦っていなければ、同じように攻めに出る。`;

export const OPERATIONS: Readonly<Record<Operation, OperationDefinition>> = Object.freeze({
  offense: { name: '攻勢', description: '敵の本陣を目指す（どこから攻め込むかは指示「目標」で決まる）。自軍の本陣へ向かう敵は、本陣に着く前に追いつけて、ほかに止める味方がいなければ、援護で止めに戻る（個性「援護」）。' },
  defense: { name: '守勢', description: '置いた位置（持ち場）で待ち、敵が見えていなければ前（敵の本陣の側）を、見えていればその敵の方を向いておき、敵が近づいたら迎え撃ちに出る。迎え撃ったあとは、前を向いたまま持ち場へ戻る（いつ出るかは個性「迎撃」で決まる）。' },
  reserve: { name: '予備', description: `ふだんは守勢と同じ。${RESERVE_RULE}` },
  ambush: { name: '待ち伏せ', description: `守勢と同じく持ち場で待つ。${AMBUSH_RULE}` },
});

/** 指定しないときの作戦 */
export const DEFAULT_OPERATION: Operation = 'offense';

/** 作戦の一覧（定義の順） */
export const OPERATION_IDS = Object.freeze(Object.keys(OPERATIONS) as Operation[]);

/** 作戦の指定 value が今ある作戦か */
export function isOperation(value: unknown): value is Operation {
  return typeof value === 'string' && Object.hasOwn(OPERATIONS, value);
}

/** 指定のない作戦を既定の作戦にする */
export function resolveOperation(value: Operation | undefined): Operation {
  return value ?? DEFAULT_OPERATION;
}

/** 部隊 unitId の作戦の指定の問題点（存在しない作戦）。空なら OK */
export function operationErrors(value: unknown, unitId: string): string[] {
  return value === undefined || isOperation(value) ? [] : [`存在しない作戦: ${unitId} (${String(value)})`];
}

/**
 * 目標。攻勢の部隊に、作戦と同じく人が指示する、敵の本陣の周りの地点（#148。docs/decisions/0018-offense-target-points.md）。
 * 地点のある目標を選んだ部隊は、その地点を経由して敵の本陣へ入る。守勢の部隊には効かない。
 * 地点は、武将に見せる盤面（自軍の本陣が下、敵の本陣が上）で、敵の本陣から横に side、手前に back ずらした地点。
 * 武将に見せる盤面は上下だけを反転するので、どちらの軍でも、左（side が負）は画面の左になる。
 * すり抜け（slip）は地点がなく、本陣と同じく敵の本陣へ向かうが、味方の戦いを助けに行かず、戦っている部隊の脇を抜ける道を選ぶ（#212。docs/decisions/0034-slip-through.md）
 */
export type Objective = 'base' | 'left' | 'right' | 'front' | 'frontLeft' | 'frontRight' | 'slip';

export interface ObjectiveDefinition {
  name: string;
  description: string;
  /**
   * 敵の本陣からのずれ。side は横の向き（-1 が左、1 が右、0 はずらさない）で、ずらす距離は盤面の広さで決まる（objectiveSide）。
   * back は手前へのずれ（マス）。本陣とすり抜けはずれがない（地点なし）
   */
  offset?: { side: -1 | 0 | 1; back: number };
}

/**
 * 目標の地点は、ユーザーの指定（#148）。10 マスの盤面で敵の本陣を (5, 10) としたとき、本陣左・右は (1, 9)・(9, 9)、本陣手前は (5, 7)、
 * 本陣手前左・右は (1, 7)・(9, 7) だった。盤面を広げたとき（#203。docs/decisions/0030-field-size.md）に回り込みのままになるよう、
 * 横のずれは、敵の本陣から盤面の端までの距離の 8 割にする（10 マスで 4 マス、15 マスで 6 マス）。手前のずれは、盤面の広さによらない
 */
const OBJECTIVE_SIDE_RATIO = 0.8;
const OBJECTIVE_SIDE_BACK = 1;
const OBJECTIVE_FRONT_BACK = 3;

/** 盤面の一辺が fieldSize のときの、目標の地点の、敵の本陣からの横のずれ（マス） */
export function objectiveSide(fieldSize: number): number {
  return (fieldSize / 2) * OBJECTIVE_SIDE_RATIO;
}

/** 既定の盤面での横のずれ（説明の文言に使う） */
const SIDE = objectiveSide(DEFAULT_CONFIG.fieldSize);

export const OBJECTIVES: Readonly<Record<Objective, ObjectiveDefinition>> = Object.freeze({
  base: { name: '本陣', description: '敵の本陣へ向かう。' },
  left: { name: '本陣左', description: `敵の本陣の左（左に ${SIDE} マス・手前に ${OBJECTIVE_SIDE_BACK} マス）を経由して、敵の本陣へ入る。`, offset: { side: -1, back: OBJECTIVE_SIDE_BACK } },
  right: { name: '本陣右', description: `敵の本陣の右（右に ${SIDE} マス・手前に ${OBJECTIVE_SIDE_BACK} マス）を経由して、敵の本陣へ入る。`, offset: { side: 1, back: OBJECTIVE_SIDE_BACK } },
  front: { name: '本陣手前', description: `敵の本陣の手前（${OBJECTIVE_FRONT_BACK} マス）を経由して、敵の本陣へ入る。`, offset: { side: 0, back: OBJECTIVE_FRONT_BACK } },
  frontLeft: { name: '本陣手前左', description: `敵の本陣の手前の左（左に ${SIDE} マス・手前に ${OBJECTIVE_FRONT_BACK} マス）を経由して、敵の本陣へ入る。`, offset: { side: -1, back: OBJECTIVE_FRONT_BACK } },
  frontRight: { name: '本陣手前右', description: `敵の本陣の手前の右（右に ${SIDE} マス・手前に ${OBJECTIVE_FRONT_BACK} マス）を経由して、敵の本陣へ入る。`, offset: { side: 1, back: OBJECTIVE_FRONT_BACK } },
  slip: { name: 'すり抜け', description: '敵の本陣へ直接向かう。味方の戦いを助けに行かず、敵と、戦っている味方の脇を抜ける（自軍の本陣へ向かう敵は、止めに戻る）。' },
});

/** 指定しないときの目標 */
export const DEFAULT_OBJECTIVE: Objective = 'base';

/** 目標の一覧（定義の順） */
export const OBJECTIVE_IDS = Object.freeze(Object.keys(OBJECTIVES) as Objective[]);

/** 部隊が目標の地点に着いたとみなす、地点からの距離（マス） */
export const OBJECTIVE_REACH = 0.5;

/** 目標の指定 value が今ある目標か */
export function isObjective(value: unknown): value is Objective {
  return typeof value === 'string' && Object.hasOwn(OBJECTIVES, value);
}

/** 指定のない目標を既定の目標にする */
export function resolveObjective(value: Objective | undefined): Objective {
  return value ?? DEFAULT_OBJECTIVE;
}

/**
 * 目標 objective の地点。武将に見せる盤面（一辺 fieldSize）で、敵の本陣 enemyGoal（自軍の本陣より上）からずらした地点。
 * 本陣・すり抜けなら undefined（地点なし）
 */
export function objectivePoint(objective: Objective, enemyGoal: Vec, fieldSize: number): Vec | undefined {
  const offset = OBJECTIVES[objective].offset;
  return offset && { x: enemyGoal.x + offset.side * objectiveSide(fieldSize), y: enemyGoal.y - offset.back };
}

/**
 * 役割（#199。docs/decisions/0029-unit-roles.md）。部隊ごとに人が選ぶ、その部隊が何をするか。
 * 軍全体で選ぶ作戦（#200）と名前がぶつからないよう、部隊ごとに選ぶものは役割と呼ぶ。
 * 保存するデータは作戦（operation）と目標（objective）のままで、役割はそこから出す（roleOf）。
 * - 正面：攻勢で、目標が本陣・本陣手前・すり抜け
 * - 迂回：攻勢で、目標が本陣左・右か本陣手前左・右
 * - 守備：守勢
 * - 予備：予備（攻めに出るまでは守備と同じ。#216）
 * - 待ち伏せ：待ち伏せ（自軍の本陣の前で敵を囲み、攻めが止んだら反撃に出る。#221）
 */
export type Role = 'frontal' | 'flank' | 'guard' | 'reserve' | 'ambush';

export interface RoleDefinition {
  name: string;
  description: string;
  operation: Operation;
  /** この役割で選べる目標（定義の順。先頭がこの役割の既定）。守備・予備・待ち伏せは目標がない */
  objectives: readonly Objective[];
}

export const ROLES: Readonly<Record<Role, RoleDefinition>> = Object.freeze({
  frontal: {
    name: '正面',
    description: '敵の本陣を正面から目指す（目標で、まっすぐ向かうか、本陣の手前を経由するか、戦っている部隊の脇をすり抜けるかを選ぶ）。自軍の本陣へ向かう敵は、本陣に着く前に追いつけて、ほかに止める味方がいなければ、援護で止めに戻る（個性「援護」）。',
    operation: 'offense',
    objectives: Object.freeze(['base', 'front', 'slip'] as const),
  },
  flank: {
    name: '迂回',
    description: '敵の本陣の横の地点を経由して、敵の本陣を目指す（目標で、どの地点を経由するかを選ぶ）。自軍の本陣へ向かう敵は、正面と同じく、援護で止めに戻る（個性「援護」）。',
    operation: 'offense',
    objectives: Object.freeze(['left', 'right', 'frontLeft', 'frontRight'] as const),
  },
  guard: {
    name: '守備',
    description: '置いた位置（持ち場）で待ち、敵が見えていなければ前（敵の本陣の側）を、見えていればその敵の方を向いておき、敵が近づいたら迎え撃ちに出る。迎え撃ったあとは、前を向いたまま持ち場へ戻る（いつ出るかは個性「迎撃」で決まる）。',
    operation: 'defense',
    objectives: Object.freeze([] as const),
  },
  reserve: {
    name: '予備',
    description: `ふだんは守備と同じ（持ち場で待ち、近づいた敵を迎え撃つ）。${RESERVE_RULE}`,
    operation: 'reserve',
    objectives: Object.freeze([] as const),
  },
  ambush: {
    name: '待ち伏せ',
    description: `守備と同じく持ち場で待つ。${AMBUSH_RULE}`,
    operation: 'ambush',
    objectives: Object.freeze([] as const),
  },
});

/** 指定しないときの役割（作戦・目標が既定のときの役割） */
export const DEFAULT_ROLE: Role = 'frontal';

/** 役割の一覧（定義の順） */
export const ROLE_IDS = Object.freeze(Object.keys(ROLES) as Role[]);

/** 役割の指定 value が今ある役割か */
export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && Object.hasOwn(ROLES, value);
}

/** 作戦 operation と目標 objective（指定がなければ既定）から、部隊の役割を出す */
export function roleOf(operation: Operation | undefined, objective: Objective | undefined): Role {
  if (resolveOperation(operation) === 'defense') return 'guard';
  if (operation === 'reserve' || operation === 'ambush') return operation;
  return (ROLES.flank.objectives as readonly Objective[]).includes(resolveObjective(objective)) ? 'flank' : 'frontal';
}

/**
 * 役割 role にするときの作戦と目標。今の目標 current がその役割で選べるなら残し、選べなければ役割の既定の目標にする。
 * 迂回の既定は、部隊が盤面の右半分にいれば本陣右、ほかは本陣左（left が真）
 */
export function roleSetup(role: Role, current: Objective | undefined, left = true): { operation: Operation; objective?: Objective } {
  const definition = ROLES[role];
  if (definition.objectives.length === 0) return { operation: definition.operation };
  const objective = resolveObjective(current);
  if (definition.objectives.includes(objective)) return { operation: definition.operation, objective };
  return { operation: definition.operation, objective: role === 'flank' && !left ? 'right' : definition.objectives[0] };
}

/** 部隊 unitId の目標の指定の問題点（存在しない目標）。空なら OK */
export function objectiveErrors(value: unknown, unitId: string): string[] {
  return value === undefined || isObjective(value) ? [] : [`存在しない目標: ${unitId} (${String(value)})`];
}
