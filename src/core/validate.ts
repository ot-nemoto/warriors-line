import { EPS, type GameConfig } from './config';
import { dist } from './geometry';
import type { Commander } from './commander';
import { objectiveErrors, operationErrors } from './operations';
import { traitErrors } from './traits';
import type { ArmySetup, MarchStart, Side } from './types';

/** 配置可能範囲（y の下限・上限） */
export function deployRange(side: Side, cfg: GameConfig): { yMin: number; yMax: number } {
  return side === 'player'
    ? { yMin: 0, yMax: cfg.deployDepth }
    : { yMin: cfg.fieldSize - cfg.deployDepth, yMax: cfg.fieldSize };
}

/**
 * 一軍の設定を検査し、問題点の一覧を返す（空なら OK）。
 * 部隊に割り当てた武将が commanders の中にいるかも検査する（省くと武将はいないものとして扱う。Simulation と同じ）。
 */
export function validateArmy(
  army: ArmySetup,
  side: Side,
  cfg: GameConfig,
  commanders: Readonly<Record<string, Commander>> = {},
): string[] {
  const errors: string[] = [];
  const { yMin, yMax } = deployRange(side, cfg);
  const ids = new Set<string>();
  for (const u of army.units) {
    if (ids.has(u.id)) errors.push(`部隊ID重複: ${u.id}`);
    if (u.commanderId !== undefined && !Object.hasOwn(commanders, u.commanderId)) {
      errors.push(`存在しない武将: ${u.id} (${u.commanderId})`);
    }
    errors.push(...traitErrors(u.traits, u.id));
    errors.push(...operationErrors(u.operation, u.id));
    errors.push(...objectiveErrors(u.objective, u.id));
    ids.add(u.id);
    const { x, y } = u.pos;
    if (x < -EPS || x > cfg.fieldSize + EPS || y < yMin - EPS || y > yMax + EPS) {
      errors.push(`配置範囲外: ${u.id} (${x}, ${y})`);
    }
    const validCondition = (condition: MarchStart | undefined): boolean => {
      if (!condition) return true;
      if (condition.kind === 'time') return Number.isFinite(condition.seconds) && condition.seconds >= 0;
      return condition.allyId !== u.id && army.units.some((ally) => ally.id === condition.allyId)
        && (condition.kind !== 'arrival' || Boolean(condition.waypointId))
        && (condition.fallback === undefined || (Number.isFinite(condition.fallback) && condition.fallback >= 0));
    };
    if (!validCondition(u.marchStart) || u.path.some((point) => !validCondition(point.next))) {
      errors.push(`進軍条件は他の味方部隊または0秒以上の時間を指定: ${u.id}`);
    }
    // 武将の付いた部隊は経路を武将が決めるので、その経由点への到着は合図にならない。
    const waitsForCommanded = (condition: MarchStart | undefined) => condition?.kind === 'arrival' &&
      army.units.some((ally) => ally.id === condition.allyId && ally.commanderId !== undefined);
    if (u.commanderId === undefined && (waitsForCommanded(u.marchStart) || u.path.some((point) => waitsForCommanded(point.next)))) {
      errors.push(`武将の付いた部隊の到着は進軍の合図にできない: ${u.id}`);
    }
    if (u.path.some((point) => point.wait !== undefined && (!Number.isFinite(point.wait) || point.wait < 0))) {
      errors.push(`経由点の待機時間は0秒以上で指定: ${u.id}`);
    }
  }
  for (let i = 0; i < army.units.length; i++) {
    for (let j = i + 1; j < army.units.length; j++) {
      if (dist(army.units[i].pos, army.units[j].pos) < cfg.unitDiameter - EPS) {
        errors.push(`部隊が重なっている: ${army.units[i].id} と ${army.units[j].id}`);
      }
    }
  }
  return errors;
}

/** 正式な対戦用の検査（総兵力・部隊数が規定どおりか）も含める */
export function validateArmyForMatch(
  army: ArmySetup,
  side: Side,
  cfg: GameConfig,
  commanders: Readonly<Record<string, Commander>> = {},
): string[] {
  const errors = validateArmy(army, side, cfg, commanders);
  if (army.units.length !== cfg.unitsPerSide) {
    errors.push(`部隊数が ${cfg.unitsPerSide} ではない: ${army.units.length}`);
  }
  return errors;
}
