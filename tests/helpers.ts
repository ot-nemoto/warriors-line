import { makeConfig as makeGameConfig, type ArmySetup, type GameConfig, type UnitSetup } from '../src/core';

/**
 * テストで使う盤面の一辺。部隊の位置を 10 マスの盤面で書いたテストが多いので、盤面の広さによらない仕組みのテストは、
 * ゲームの既定（#203 で 15 マス）ではなく、10 マスの盤面で動かす（docs/decisions/0030-field-size.md）
 */
export const TEST_FIELD_SIZE = 10;

/** テスト用の設定。盤面を 10 マスにして、ほかは makeConfig と同じ */
export function makeConfig(overrides: Partial<GameConfig> = {}): GameConfig {
  return makeGameConfig({ fieldSize: TEST_FIELD_SIZE, ...overrides });
}

/** 部隊の進軍ルートと反応に既定値を補う */
export function soloArmy(
  units: (Omit<UnitSetup, 'path' | 'reaction'> & Partial<Pick<UnitSetup, 'path' | 'reaction'>>)[],
): ArmySetup {
  return {
    units: units.map((u) => ({
      ...u,
      path: u.path ?? [],
      reaction: u.reaction ?? 'advance',
    })),
  };
}
