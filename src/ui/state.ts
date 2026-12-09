import { DEFAULT_CONFIG, makeConfig, type DamageMode, type GameConfig } from '../core/config';
import { TRAITS, TRAIT_IDS, type TraitId, type TraitSetup } from '../core/traits';
import type { ArmySetup, Reaction, UnitSetup, UnitType, Vec } from '../core/types';
import { GENERAL_ID } from '../data/commanders';
import { getPreset, PRESETS } from '../data/presets';

/** プレイヤーの編制・配置・個性と、対戦設定 */
export interface PlayerPlan {
  army: ArmySetup;
  presetId: string;
  damageMode: DamageMode;
  battleRippleRadius?: number;
}

/** 敵の部隊：選んだプリセットのまま使う */
export function enemyArmyFor(plan: PlayerPlan): ArmySetup {
  return structuredClone(getPreset(plan.presetId).army);
}

interface LegacyPlan {
  army: {
    units: Omit<UnitSetup, 'path' | 'reaction'>[];
    groups: { unitIds: string[]; path: Vec[]; reaction: Reaction }[];
  };
  presetId: string;
  damageMode: DamageMode;
}

const STORAGE_KEY = 'battle-formation:plan:v2';
const LEGACY_STORAGE_KEY = 'battle-formation:plan:v1';

const FIELD_LINE_STORAGE_KEY = 'battle-formation:field-lines';
export const FIELD_LINE_KEYS = ['sight', 'movement', 'combat', 'insight', 'ripple'] as const;
export type FieldLineVisibility = Record<(typeof FIELD_LINE_KEYS)[number], boolean>;

export function loadFieldLines(): FieldLineVisibility {
  const visibility: FieldLineVisibility = { sight: true, movement: true, combat: true, insight: true, ripple: true };
  try {
    // 前の版の矢印の表示設定（route・enemyRoute）は読まない
    const saved = JSON.parse(localStorage.getItem(FIELD_LINE_STORAGE_KEY) ?? 'null') as Partial<FieldLineVisibility> | null;
    for (const key of FIELD_LINE_KEYS) {
      const value = saved?.[key];
      if (typeof value === 'boolean') visibility[key] = value;
    }
  } catch {
    /* 保存値を読めない場合は全線を表示する */
  }
  return visibility;
}

export function saveFieldLines(visibility: FieldLineVisibility): void {
  try {
    localStorage.setItem(FIELD_LINE_STORAGE_KEY, JSON.stringify(visibility));
  } catch {
    /* この画面での切り替えは続けられる */
  }
}

export function configFor(plan: PlayerPlan): GameConfig {
  const radius = plan.battleRippleRadius;
  const battleRippleRadius = typeof radius === 'number' && Number.isFinite(radius)
    ? Math.min(Math.max(radius, 0), DEFAULT_CONFIG.fieldSize)
    : DEFAULT_CONFIG.battleRippleRadius;
  return makeConfig({ damageMode: plan.damageMode, battleRippleRadius });
}

/**
 * 前の版の武将の型を、同じ動きになる個性に読み替える（型は 0008 でなくした）。
 * 突撃型（charger）は個性なしになる。
 * dropped は、その型では効かなかったので、保存してあっても捨てる個性（今はどの部隊にも効くので、残すと動きが変わる。#102 のレビュー）
 */
const LEGACY_COMMANDER_TRAITS: Readonly<Record<string, { traits: TraitSetup; dropped: readonly TraitId[] }>> = {
  charger: { traits: {}, dropped: [] },
  waiter: { traits: { waiting: 'cue' }, dropped: [] },
  raider: { traits: { stance: 'avoid' }, dropped: ['matchup', 'support'] },
  guard: { traits: { post: 'base' }, dropped: ['matchup', 'support'] },
};

/** 初期状態：槍4・騎馬3・弓3 を2列に並べ、個性は付けない（全部隊が敵の本陣へ押し通す） */
export function defaultPlan(): PlayerPlan {
  const types: UnitType[] = ['spear', 'spear', 'spear', 'spear', 'cavalry', 'cavalry', 'cavalry', 'archer', 'archer', 'archer'];
  const units: UnitSetup[] = types.map((type, i) => ({
    id: `u${i + 1}`,
    type,
    pos: i < 5 ? { x: 1 + i * 2, y: 2.5 } : { x: 1 + (i - 5) * 2, y: 1 },
    path: [],
    reaction: 'advance',
    commanderId: GENERAL_ID,
  }));
  return { army: { units }, presetId: PRESETS[0].id, damageMode: 'all' };
}

/**
 * 保存した個性から、今ある個性と段階の指定だけを残す。残らなければ undefined（すべて既定の段階）。
 * 今はない個性・段階や、個性のない前の版の保存データは、既定の段階にそろう。
 */
export function normalizeTraits(saved: unknown): TraitSetup | undefined {
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return undefined;
  const entries = TRAIT_IDS
    .filter((id) => Object.hasOwn(saved, id))
    .map((id) => [id, (saved as Record<string, unknown>)[id]] as const)
    .filter(([id, level]) => typeof level === 'string' && Object.hasOwn(TRAITS[id].levels, level));
  return entries.length ? Object.fromEntries(entries) as TraitSetup : undefined;
}

/** 最初の版（v1）の保存データ：部隊の配置と兵種だけを引き継ぐ（経路と反応は、武将が決めるので使わない） */
function migratePlan(plan: LegacyPlan): PlayerPlan {
  const units = plan.army.units.map((unit): UnitSetup => ({ ...unit, path: [], reaction: 'advance' }));
  return normalizePlan({ ...plan, army: { units } });
}

/**
 * 読み込んだ作戦を、今の画面で扱える形にそろえる。
 * - 部隊は武将の判断で動くので、経路と進軍の合図を外し、全部隊に武将を付ける
 * - 前の版の武将の型は、同じ動きになる個性に読み替える（LEGACY_COMMANDER_TRAITS）。保存した個性があれば、そちらを優先する。
 *   ただし、その型では効かなかった個性は捨てる
 * - 個性は、今ある個性と段階の指定だけを残す（normalizeTraits）
 * - 前の版の、敵の部隊に付けた武将（enemyCommanders）は捨てる（敵はプリセットのまま使う）
 */
export function normalizePlan(plan: PlayerPlan): PlayerPlan {
  for (const unit of plan.army.units) {
    const legacy = typeof unit.commanderId === 'string' && Object.hasOwn(LEGACY_COMMANDER_TRAITS, unit.commanderId)
      ? LEGACY_COMMANDER_TRAITS[unit.commanderId]
      : undefined;
    // 保存した個性は、先に今ある個性と段階だけにそろえる（形の崩れた値で、読み替えた個性を消さないため）
    const saved: Record<string, unknown> = { ...normalizeTraits(unit.traits) };
    for (const id of legacy?.dropped ?? []) delete saved[id];
    unit.commanderId = GENERAL_ID;
    unit.path = [];
    delete unit.marchStart;
    const traits = normalizeTraits({ ...legacy?.traits, ...saved });
    if (traits) unit.traits = traits;
    else delete unit.traits;
  }
  delete (plan as PlayerPlan & { enemyCommanders?: unknown }).enemyCommanders;
  return plan;
}

export function loadPlan(): PlayerPlan {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const plan = JSON.parse(raw) as PlayerPlan;
      if (plan.army?.units?.length && plan.army.units.every((unit) => Array.isArray(unit.path))) return normalizePlan(plan);
    }
  } catch {
    /* 旧版の保存データがあれば読み込む */
  }
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (raw) {
      const plan = JSON.parse(raw) as LegacyPlan;
      if (plan.army?.units?.length && Array.isArray(plan.army.groups)) return migratePlan(plan);
    }
  } catch {
    /* 読めなければ初期状態 */
  }
  return defaultPlan();
}

export function savePlan(plan: PlayerPlan): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(plan));
  } catch {
    /* 保存できなくても続行 */
  }
}
