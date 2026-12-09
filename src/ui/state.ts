import { DEFAULT_CONFIG, makeConfig, type DamageMode, type GameConfig } from '../core/config';
import { TRAITS, TRAIT_IDS, type TraitSetup } from '../core/traits';
import type { ArmySetup, Reaction, UnitSetup, UnitType, Vec } from '../core/types';
import { COMMANDERS } from '../data/commanders';
import { getPreset, PRESETS } from '../data/presets';

/** プレイヤーの編制・配置・武将と、対戦設定 */
export interface PlayerPlan {
  army: ArmySetup;
  presetId: string;
  damageMode: DamageMode;
  battleRippleRadius?: number;
  /** 敵の部隊に、プリセットの武将に代えて付けた武将。プリセットごとに、部隊 ID から武将 ID への対応で持つ */
  enemyCommanders?: Record<string, Record<string, string>>;
}

/** 敵の部隊：選んだプリセットの武将を、そのプリセットで敵の部隊に付けた武将で置き換える */
export function enemyArmyFor(plan: PlayerPlan): ArmySetup {
  const assigned = plan.enemyCommanders?.[plan.presetId] ?? {};
  const army = structuredClone(getPreset(plan.presetId).army);
  for (const unit of army.units) {
    const commanderId = assigned[unit.id];
    if (commanderId !== undefined) unit.commanderId = commanderId;
  }
  return army;
}

/** 選んだプリセットの敵の部隊に武将を付ける。commanderId がなければ外し、プリセットの武将に戻す */
export function setEnemyCommander(plan: PlayerPlan, unitIds: readonly string[], commanderId: string | undefined): void {
  const all = plan.enemyCommanders ??= {};
  const assigned = { ...all[plan.presetId] };
  for (const unitId of unitIds) {
    if (commanderId === undefined) delete assigned[unitId];
    else assigned[unitId] = commanderId;
  }
  if (Object.keys(assigned).length) all[plan.presetId] = assigned;
  else delete all[plan.presetId];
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

/** 武将の決まっていない部隊に付ける武将 */
export const DEFAULT_COMMANDER_ID = 'charger';

/** 初期状態：槍4・騎馬3・弓3 を2列に並べ、全部隊を突撃型にする */
export function defaultPlan(): PlayerPlan {
  const types: UnitType[] = ['spear', 'spear', 'spear', 'spear', 'cavalry', 'cavalry', 'cavalry', 'archer', 'archer', 'archer'];
  const units: UnitSetup[] = types.map((type, i) => ({
    id: `u${i + 1}`,
    type,
    pos: i < 5 ? { x: 1 + i * 2, y: 2.5 } : { x: 1 + (i - 5) * 2, y: 1 },
    path: [],
    reaction: 'advance',
    commanderId: DEFAULT_COMMANDER_ID,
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
 * - 部隊は武将の判断で動くので、経路と進軍の合図を外し、武将のない部隊（前の版の保存データ）や今はいない武将の部隊には突撃型を付ける
 * - 今はいない武将と、今はいない敵の部隊への割り当てを外す（画面で選び直せない値を残さないため）
 * - 個性は、今ある個性と段階の指定だけを残す（normalizeTraits）
 */
export function normalizePlan(plan: PlayerPlan): PlayerPlan {
  const known = (id: unknown) => typeof id === 'string' && Object.hasOwn(COMMANDERS, id);
  for (const unit of plan.army.units) {
    if (!known(unit.commanderId)) unit.commanderId = DEFAULT_COMMANDER_ID;
    unit.path = [];
    delete unit.marchStart;
    const traits = normalizeTraits(unit.traits);
    if (traits) unit.traits = traits;
    else delete unit.traits;
  }
  const enemy = plan.enemyCommanders;
  if (enemy !== undefined) {
    const kept: Record<string, Record<string, string>> = {};
    for (const [presetId, assigned] of Object.entries(typeof enemy === 'object' && enemy ? enemy : {})) {
      const preset = PRESETS.find((p) => p.id === presetId);
      if (!preset || typeof assigned !== 'object' || !assigned) continue;
      const entries = Object.entries(assigned)
        .filter(([unitId, commanderId]) => known(commanderId) && preset.army.units.some((unit) => unit.id === unitId));
      if (entries.length) kept[presetId] = Object.fromEntries(entries);
    }
    if (Object.keys(kept).length) plan.enemyCommanders = kept;
    else delete plan.enemyCommanders;
  }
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
