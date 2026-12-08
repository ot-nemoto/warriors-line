import { DEFAULT_CONFIG, makeConfig, type DamageMode, type GameConfig } from '../core/config';
import type { ArmySetup, Reaction, UnitSetup, UnitType, Vec } from '../core/types';
import { COMMANDERS } from '../data/commanders';
import { PRESETS } from '../data/presets';

/** プレイヤーの編制・配置・指示と、対戦設定 */
export interface PlayerPlan {
  army: ArmySetup;
  presetId: string;
  damageMode: DamageMode;
  battleRippleRadius?: number;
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
export const FIELD_LINE_KEYS = ['sight', 'movement', 'combat', 'route', 'enemyRoute', 'ripple'] as const;
export type FieldLineVisibility = Record<(typeof FIELD_LINE_KEYS)[number], boolean>;

export function loadFieldLines(): FieldLineVisibility {
  const visibility: FieldLineVisibility = { sight: true, movement: true, combat: true, route: true, enemyRoute: true, ripple: true };
  try {
    const saved = JSON.parse(localStorage.getItem(FIELD_LINE_STORAGE_KEY) ?? 'null') as Partial<FieldLineVisibility> | null;
    for (const key of FIELD_LINE_KEYS) {
      const value = saved?.[key];
      if (typeof value === 'boolean') visibility[key] = value;
    }
    // 敵の設定が増える前のデータでは、従来の矢印の表示設定を引き継ぐ。
    if (typeof saved?.enemyRoute !== 'boolean') visibility.enemyRoute = visibility.route;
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

/** 初期状態：槍4・騎馬3・弓3 を2列に並べる（矢印なし・反応「進む」） */
export function defaultPlan(): PlayerPlan {
  const types: UnitType[] = ['spear', 'spear', 'spear', 'spear', 'cavalry', 'cavalry', 'cavalry', 'archer', 'archer', 'archer'];
  const units: UnitSetup[] = types.map((type, i) => ({
    id: `u${i + 1}`,
    type,
    pos: i < 5 ? { x: 1 + i * 2, y: 2.5 } : { x: 1 + (i - 5) * 2, y: 1 },
    path: [],
    reaction: 'advance',
  }));
  return { army: { units }, presetId: PRESETS[0].id, damageMode: 'all' };
}

function migratePlan(plan: LegacyPlan): PlayerPlan {
  const orders = new Map<string, Pick<UnitSetup, 'path' | 'reaction'>>();
  const clamp = (value: number) => Math.min(Math.max(value, 0), DEFAULT_CONFIG.fieldSize);
  for (const group of plan.army.groups) {
    const members = plan.army.units.filter((unit) => group.unitIds.includes(unit.id));
    if (members.length === 0) continue;
    const center = members.reduce(
      (sum, unit) => ({ x: sum.x + unit.pos.x / members.length, y: sum.y + unit.pos.y / members.length }),
      { x: 0, y: 0 },
    );
    for (const unit of members) {
      orders.set(unit.id, {
        reaction: group.reaction,
        path: group.path.map((point) => ({
          x: clamp(point.x + (unit.pos.x - center.x)),
          y: clamp(point.y + (unit.pos.y - center.y)),
        })),
      });
    }
  }
  const units = plan.army.units.map((unit): UnitSetup => ({
    ...unit,
    ...(orders.get(unit.id) ?? { path: [], reaction: 'advance' }),
  }));
  return { ...plan, army: { units } };
}

/** 今はいない武将の割り当てを外す（画面で選び直せない値を残さないため） */
function dropUnknownCommanders(plan: PlayerPlan): PlayerPlan {
  for (const unit of plan.army.units) {
    if (unit.commanderId !== undefined && !Object.hasOwn(COMMANDERS, unit.commanderId)) delete unit.commanderId;
  }
  return plan;
}

export function loadPlan(): PlayerPlan {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const plan = JSON.parse(raw) as PlayerPlan;
      if (plan.army?.units?.length && plan.army.units.every((unit) => Array.isArray(unit.path))) return dropUnknownCommanders(plan);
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
