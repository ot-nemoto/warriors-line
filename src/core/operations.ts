import type { Vec } from './types';

/**
 * 作戦。軍として、各武将（部隊）に「攻勢」か「守勢」かを指定する（#126）。
 * 個性（部隊の動き方の癖）とは別で、武将が何のために動くか（敵の本陣を目指すか、自軍の本陣を守るか）を決める。
 * 個性「迎撃」は、守勢の武将が、いつ迎え撃ちに出るかを決める（docs/decisions/0014-operations.md）。
 */
export type Operation = 'offense' | 'defense';

export interface OperationDefinition {
  name: string;
  description: string;
}

export const OPERATIONS: Readonly<Record<Operation, OperationDefinition>> = Object.freeze({
  offense: { name: '攻勢', description: '敵の本陣を目指す（どこから攻め込むかは指示「目標」で決まる）。自軍の本陣へ向かう敵は、本陣に着く前に追いつけて、ほかに止める味方がいなければ、援護で止めに戻る（個性「援護」）。' },
  defense: { name: '守勢', description: '自軍の本陣から 2 マスの地点で待ち、見えている敵の方へ向きを変えておき、敵が近づいたら迎え撃ちに出る（いつ出るかは個性「迎撃」で決まる）。' },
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
 * 本陣以外を選んだ部隊は、その地点を経由して敵の本陣へ入る。守勢の部隊には効かない。
 * 地点は、武将に見せる盤面（自軍の本陣が下、敵の本陣が上）で、敵の本陣から横に side、手前に back ずらした地点。
 * 武将に見せる盤面は上下だけを反転するので、どちらの軍でも、左（side が負）は画面の左になる。
 */
export type Objective = 'base' | 'left' | 'right' | 'front' | 'frontLeft' | 'frontRight';

export interface ObjectiveDefinition {
  name: string;
  description: string;
  /** 敵の本陣からのずれ（マス）。side は横（負が左）、back は手前。本陣はずれがない（地点なし） */
  offset?: { side: number; back: number };
}

/**
 * 目標の地点は、ユーザーの指定（#148）。敵の本陣を (5, 10) とした盤面で、本陣左・右は (1, 9)・(9, 9)、本陣手前は (5, 7)、
 * 本陣手前左・右は (1, 7)・(9, 7)。横は敵の本陣から 4 マス、手前は 1 マス（左右）か 3 マス（手前）
 */
const OBJECTIVE_SIDE = 4;
const OBJECTIVE_SIDE_BACK = 1;
const OBJECTIVE_FRONT_BACK = 3;

export const OBJECTIVES: Readonly<Record<Objective, ObjectiveDefinition>> = Object.freeze({
  base: { name: '本陣', description: '敵の本陣へ向かう。' },
  left: { name: '本陣左', description: '敵の本陣の左（左に 4 マス・手前に 1 マス）を経由して、敵の本陣へ入る。', offset: { side: -OBJECTIVE_SIDE, back: OBJECTIVE_SIDE_BACK } },
  right: { name: '本陣右', description: '敵の本陣の右（右に 4 マス・手前に 1 マス）を経由して、敵の本陣へ入る。', offset: { side: OBJECTIVE_SIDE, back: OBJECTIVE_SIDE_BACK } },
  front: { name: '本陣手前', description: '敵の本陣の手前（3 マス）を経由して、敵の本陣へ入る。', offset: { side: 0, back: OBJECTIVE_FRONT_BACK } },
  frontLeft: { name: '本陣手前左', description: '敵の本陣の手前の左（左に 4 マス・手前に 3 マス）を経由して、敵の本陣へ入る。', offset: { side: -OBJECTIVE_SIDE, back: OBJECTIVE_FRONT_BACK } },
  frontRight: { name: '本陣手前右', description: '敵の本陣の手前の右（右に 4 マス・手前に 3 マス）を経由して、敵の本陣へ入る。', offset: { side: OBJECTIVE_SIDE, back: OBJECTIVE_FRONT_BACK } },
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
 * 目標 objective の地点。武将に見せる盤面で、敵の本陣 enemyGoal（自軍の本陣より上）からずらした地点。本陣なら undefined（地点なし）
 */
export function objectivePoint(objective: Objective, enemyGoal: Vec): Vec | undefined {
  const offset = OBJECTIVES[objective].offset;
  return offset && { x: enemyGoal.x + offset.side, y: enemyGoal.y - offset.back };
}

/** 部隊 unitId の目標の指定の問題点（存在しない目標）。空なら OK */
export function objectiveErrors(value: unknown, unitId: string): string[] {
  return value === undefined || isObjective(value) ? [] : [`存在しない目標: ${unitId} (${String(value)})`];
}
