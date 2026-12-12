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
  offense: { name: '攻勢', description: '敵の本陣を目指す（途中で何を目指すかは個性「目標」で決まる）。自軍の本陣に敵が迫っても、止めに戻らない。' },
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
