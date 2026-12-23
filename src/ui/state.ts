import { DEFAULT_CONFIG, makeConfig, type DamageMode, type GameConfig } from '../core/config';
import { DEFAULT_OBJECTIVE, DEFAULT_OPERATION, isObjective, isOperation, type Operation } from '../core/operations';
import { TRAITS, TRAIT_IDS, type TraitId, type TraitSetup } from '../core/traits';
import type { ArmySetup, Reaction, Side, UnitSetup, UnitType, Vec } from '../core/types';
import { deployRange } from '../core/validate';
import { GENERAL_ID } from '../data/commanders';
import { fitArmy, getPreset, mirrorArmy, PRESET_FIELD_SIZE, PRESETS } from '../data/presets';
import { clampGuards, isStrategyId, presetStrategy, type ArmyStrategy } from '../data/strategies';

/**
 * 設定画面で決める、両軍の編制・配置・個性と、戦闘のルール。
 * このゲームは検証のための試作なので、青（味方）と赤（敵）を同じように、部隊の数も含めて自由に変えられる（docs/decisions/0009-free-armies.md）
 */
export interface PlayerPlan {
  /** 青（味方）の編制 */
  army: ArmySetup;
  /** 赤（敵）の編制。前の版の保存データにはない（読み込むときに、選んでいたプリセットの写しにする） */
  enemy: ArmySetup;
  /** 最後に選んだプリセット（「プリセットから読み込む」の選択欄の初めの値） */
  presetId: string;
  damageMode: DamageMode;
  battleRippleRadius?: number;
  /**
   * 軍ごとの作戦と守りの数（#200）。ない軍は「作戦なし」（部隊ごとに役割を選ぶ。前の版の保存データも同じ）。
   * 部隊の役割は、作戦を選んだときに部隊へ入れてあるので、読み込むときに入れ直さない
   */
  strategies?: Partial<Record<Side, ArmyStrategy>>;
}

/**
 * プリセットの編制の写し。一辺 fieldSize の盤面へ移し（プリセットは 10 マスの盤面で書いてある。#203）、
 * 赤にはそのまま置き、青には上下を反転して自軍の側に置く（プリセットは赤の配置として作ってある。鏡像の対戦と同じ mirrorArmy を使う）
 */
export function presetArmy(presetId: string, side: Side, fieldSize = DEFAULT_CONFIG.fieldSize): ArmySetup {
  const army = fitArmy(structuredClone(getPreset(presetId).army), PRESET_FIELD_SIZE, fieldSize);
  return side === 'enemy' ? army : mirrorArmy(army, fieldSize);
}

/** 対戦に使う両軍の編制（写し。対戦しても作戦は変わらない） */
export function armiesFor(plan: PlayerPlan): { player: ArmySetup; enemy: ArmySetup } {
  return { player: structuredClone(plan.army), enemy: structuredClone(plan.enemy) };
}

/** 部隊を足すときの新しい部隊 ID（u1, u2, … のうち、使われていない一番小さい番号） */
export function newUnitId(army: ArmySetup): string {
  const ids = new Set(army.units.map((unit) => unit.id));
  let n = 1;
  while (ids.has(`u${n}`)) n++;
  return `u${n}`;
}

/** 部隊を足す位置を探す刻み（マス） */
const FREE_POINT_STEP = 0.25;

/**
 * 部隊を足す位置。配置範囲の中（部隊がはみ出さない範囲）を、自軍の本陣に近い列から順に、左から FREE_POINT_STEP 刻みで探し、
 * どの部隊とも重ならない最初の位置を返す。空きがなければ undefined
 */
export function freeDeployPoint(army: ArmySetup, side: Side, cfg: GameConfig): Vec | undefined {
  const { yMin, yMax } = deployRange(side, cfg);
  const half = cfg.unitDiameter / 2;
  const steps = (from: number, to: number) =>
    Array.from({ length: Math.floor((to - from) / FREE_POINT_STEP + 1e-9) + 1 }, (_, i) => from + i * FREE_POINT_STEP);
  const rows = steps(yMin + half, yMax - half);
  if (side === 'enemy') rows.reverse();
  for (const y of rows) {
    for (const x of steps(half, cfg.fieldSize - half)) {
      if (army.units.every((unit) => Math.hypot(unit.pos.x - x, unit.pos.y - y) >= cfg.unitDiameter - 1e-9)) return { x, y };
    }
  }
  return undefined;
}

interface LegacyPlan {
  army: {
    units: Omit<UnitSetup, 'path' | 'reaction'>[];
    groups: { unitIds: string[]; path: Vec[]; reaction: Reaction }[];
  };
  presetId: string;
  damageMode: DamageMode;
}

/** 保存の版。v3 から、部隊の位置を 15 マスの盤面の座標で持つ（#203） */
const STORAGE_KEY = 'battle-formation:plan:v3';
/** 前の版（v2）。部隊の位置を 10 マスの盤面の座標で持つ */
const PREVIOUS_STORAGE_KEY = 'battle-formation:plan:v2';
/** 最初の版（v1）。部隊の位置を 10 マスの盤面の座標で持つ */
const LEGACY_STORAGE_KEY = 'battle-formation:plan:v1';
/** v1・v2 の保存データの盤面の一辺 */
const PREVIOUS_FIELD_SIZE = 10;

const FIELD_LINE_STORAGE_KEY = 'battle-formation:field-lines';
export const FIELD_LINE_KEYS = ['reaction', 'movement', 'combat', 'sight', 'ripple', 'support'] as const;
export type FieldLineVisibility = Record<(typeof FIELD_LINE_KEYS)[number], boolean>;

export function loadFieldLines(): FieldLineVisibility {
  // 援護で向かう敵（#180）は、動きを確かめるときに使う線なので、既定では出さない（保存値がない前の版でも出さない）
  const visibility: FieldLineVisibility = { reaction: true, movement: true, combat: true, sight: true, ripple: true, support: false };
  try {
    // 前の版の矢印の表示設定（route・enemyRoute）は読まない
    const raw = JSON.parse(localStorage.getItem(FIELD_LINE_STORAGE_KEY) ?? 'null') as Record<string, unknown> | null;
    // #125 より前の版では、sight が反応する距離（1.5 マス）の円、insight が読みの範囲（今の索敵範囲）だった。
    // 今の版の保存値には reaction があるので、なければ前の版として読み替える
    const saved = raw && !Object.hasOwn(raw, 'reaction') ? { ...raw, reaction: raw.sight, sight: raw.insight } : raw;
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
 * 前の版の武将の型を、同じ動きになる個性と作戦に読み替える（型は 0008 でなくした。守将型は作戦「守勢」）。
 * 突撃型（charger）は個性なしになる。待機型（waiter）・本陣狙い型（raider）は、個性「待ち」「戦い方」を削除した（#142）ので、個性なしになる。
 * dropped は、その型では効かなかったので、保存してあっても捨てる個性（今はどの部隊にも効くので、残すと動きが変わる。#102 のレビュー）
 */
const LEGACY_COMMANDER_TRAITS: Readonly<Record<string, { traits: TraitSetup; operation?: Operation; dropped: readonly TraitId[] }>> = {
  charger: { traits: {}, dropped: [] },
  waiter: { traits: {}, dropped: [] },
  raider: { traits: {}, dropped: ['support'] },
  guard: { traits: {}, operation: 'defense', dropped: ['support'] },
};

/** 初期状態（盤面の一辺 fieldSize。テストでは 10 マスの盤面でも使う）：青は槍4・騎馬3・弓3 を2列に並べ、個性は付けない（全部隊が敵の本陣へ押し通し、助けに行ける味方の戦いがあれば援護する（援護の既定は一番危険。#174））。赤は最初のプリセット */
export function defaultPlan(fieldSize = DEFAULT_CONFIG.fieldSize): PlayerPlan {
  const types: UnitType[] = ['spear', 'spear', 'spear', 'spear', 'cavalry', 'cavalry', 'cavalry', 'archer', 'archer', 'archer'];
  // 位置は 10 マスの盤面で書き、プリセットと同じく今の盤面へ移す（#203）
  const units: UnitSetup[] = types.map((type, i) => ({
    id: `u${i + 1}`,
    type,
    pos: i < 5 ? { x: 1 + i * 2, y: 2.5 } : { x: 1 + (i - 5) * 2, y: 1 },
    path: [],
    reaction: 'advance',
    commanderId: GENERAL_ID,
  }));
  const army = fitArmy({ units }, PRESET_FIELD_SIZE, fieldSize);
  const enemy = presetArmy(PRESETS[0].id, 'enemy', fieldSize);
  // 青は全部隊が正面なので総攻撃（守り 0）、赤はプリセットと同じ作戦（#200）
  return {
    army, enemy, presetId: PRESETS[0].id, damageMode: DEFAULT_CONFIG.damageMode,
    strategies: { player: { id: 'allOut', guards: 0 }, enemy: presetStrategy(enemy) },
  };
}

/**
 * 保存した個性から、今ある個性と段階の指定だけを残す。残らなければ undefined（すべて既定の段階）。
 * 今はない個性・段階や、個性のない前の版の保存データは、既定の段階にそろう。
 */
export function normalizeTraits(raw: unknown): TraitSetup | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  // 前の版の個性「読み」（insight）は、個性「索敵」（sight）にした（#125）。段階（1〜5）はそのまま引き継ぎ、
  // 「なし」など今はない段階は、下で既定の段階にそろう
  let saved: object = Object.hasOwn(raw, 'insight') && !Object.hasOwn(raw, 'sight')
    ? { ...raw, sight: (raw as Record<string, unknown>).insight }
    : raw;
  // 前の版の個性「交戦」（engage）・その前の名前の「目標」（target）は、#151 で削除したので、下で今はない個性として捨てる
  // 前の版の援護の段階は、#174 で「どの戦いを先に助けるか」の段階にした。なし・救援と、その前の届く範囲の段階（1〜3。#138 で救援にした）は
  // 一番危険（既定なので持たない）に、加勢は一番効率にする
  const support = (saved as Record<string, unknown>).support;
  if (Object.hasOwn(saved, 'support') && typeof support === 'string' && ['none', 'rescue', 's1', 's2', 's3'].includes(support)) {
    const { support: _dropped, ...rest } = saved as Record<string, unknown>;
    saved = rest;
  } else if (support === 'reinforce') {
    saved = { ...saved, support: 'efficient' };
  }
  // 前の版の個性「到達後」は #170 でなくしたので、下で今はない個性として捨てる。段階「誘い出し」は索敵時の誘引にした（#170）ので、
  // 索敵時を指定していなければ、索敵時の誘引にする
  if ((saved as Record<string, unknown>).afterArrival === 'lure' && !Object.hasOwn(saved, 'onSight')) saved = { ...saved, onSight: 'lure' };
  // 前の版の索敵時の段階「目標優先」は、今の既定（指示「忠実」・索敵時「直進」）と同じ動きなので、索敵時を捨てる（#172）。
  // 索敵時のほかの段階を選んでいて、指示を指定していなければ、今までどおり地点に着く前から反応するように、指示を「軽視」にする
  const onSight = (saved as Record<string, unknown>).onSight;
  if (onSight === 'objective') {
    const { onSight: _dropped, ...rest } = saved as Record<string, unknown>;
    saved = rest;
  } else if (typeof onSight === 'string' && Object.hasOwn(TRAITS.onSight.levels, onSight) && !Object.hasOwn(saved, 'orders')) {
    saved = { ...saved, orders: 'disregard' };
  }
  const entries = TRAIT_IDS
    .filter((id) => Object.hasOwn(saved, id))
    .map((id) => [id, (saved as Record<string, unknown>)[id]] as const)
    .filter(([id, level]) => typeof level === 'string' && Object.hasOwn(TRAITS[id].levels, level));
  return entries.length ? Object.fromEntries(entries) as TraitSetup : undefined;
}

/**
 * 部隊の個性 traits の、個性 id を段階 level にしたもの（設定画面で段階を押したとき）。押した個性だけを持たせるが、
 * 索敵時を選ぶときは、指示の指定がなければ既定の段階（忠実）も持たせる。保存データに版の印がなく、指示のない索敵時の指定は
 * 前の版（#172 より前）のものとして指示「軽視」に読み替える（normalizeTraits）ため（PR #173 のレビュー）
 */
export function withTrait(traits: TraitSetup | undefined, id: TraitId, level: string): TraitSetup {
  const next = { ...traits, [id]: level } as TraitSetup;
  return id === 'onSight' && !Object.hasOwn(next, 'orders') ? { ...next, orders: TRAITS.orders.defaultLevel } : next;
}

/**
 * 最初の版（v1）の保存データ：部隊の配置と兵種だけを引き継ぐ（経路と反応は、武将が決めるので使わない）。
 * 位置は、v2 と同じく 10 マスの盤面から今の盤面へ移す（#203）
 */
function migratePlan(plan: LegacyPlan): PlayerPlan {
  const units = fitArmy(
    { units: plan.army.units.map((unit): UnitSetup => ({ ...unit, path: [], reaction: 'advance' })) },
    PREVIOUS_FIELD_SIZE, DEFAULT_CONFIG.fieldSize,
  ).units;
  // 赤の編制は持たないので、normalizePlan が選んでいたプリセットの写しにする
  return normalizePlan({ ...plan, army: { units } } as PlayerPlan);
}

/**
 * 読み込んだ作戦を、今の画面で扱える形にそろえる。
 * - 部隊は武将の判断で動くので、経路と進軍の合図を外し、全部隊に武将を付ける
 * - 前の版の武将の型は、同じ動きになる個性と作戦に読み替える（LEGACY_COMMANDER_TRAITS）。保存した個性があれば、そちらを優先する。
 *   ただし、その型では効かなかった個性は捨てる
 * - 個性は、今ある個性と段階の指定だけを残す（normalizeTraits）。前の版の個性「守り」の段階（1〜3・迎撃）は、既定の段階になる
 * - 作戦は、守勢だけを残す（攻勢は既定なので持たない）。前の版の個性「持ち場」が「本陣の前」の部隊は守勢にする
 * - 目標は、攻勢の部隊の、本陣以外の今ある目標だけを残す（本陣は既定なので持たない。守勢の部隊には効かないので捨てる。#148）
 * - 前の版の、敵の部隊に付けた武将（enemyCommanders）は捨てる
 * - 赤の編制も、同じように部隊の形をそろえる。赤の編制がない（前の版）か、形が崩れていれば、選んでいたプリセットの写しにする
 * - 知らないプリセットを選んでいたら、最初のプリセットにする
 * - 軍ごとの作戦は、今ある作戦だけを残す（#200）。赤をプリセットの写しにしたときは、赤の作戦もプリセットと同じにする
 */
export function normalizePlan(plan: PlayerPlan): PlayerPlan {
  normalizeUnits(plan.army.units);
  delete (plan as PlayerPlan & { enemyCommanders?: unknown }).enemyCommanders;
  if (!PRESETS.some((preset) => preset.id === plan.presetId)) plan.presetId = PRESETS[0].id;
  // ダメージ方式がないか読めなければ、既定（接敵中の全員へ）にする。そのままだと、画面の欄は空になり、戦闘は「1 部隊だけへ」で動く（#208）
  if (!DAMAGE_MODES.includes(plan.damageMode)) plan.damageMode = DEFAULT_CONFIG.damageMode;
  // 赤の編制がない（前の版）か、形が崩れていれば、選んでいたプリセットの写しにする
  const strategies = normalizeStrategies(plan.strategies) ?? {};
  if (validArmy(plan.enemy)) {
    normalizeUnits(plan.enemy.units);
  } else {
    plan.enemy = presetArmy(plan.presetId, 'enemy');
    // 赤をプリセットの写しにしたら、作戦もプリセットと同じにする（#200）
    strategies.enemy = presetStrategy(plan.enemy);
  }
  if (Object.keys(strategies).length) plan.strategies = strategies;
  else delete plan.strategies;
  return plan;
}

/**
 * 保存した軍ごとの作戦（#200）を、今ある作戦だけにそろえる。守りの数は 0〜5 の整数にし、カスタムの印は true のときだけ残す。
 * 残らなければ undefined（どちらの軍も作戦なし）
 */
function normalizeStrategies(raw: unknown): PlayerPlan['strategies'] {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const strategies: NonNullable<PlayerPlan['strategies']> = {};
  for (const side of ['player', 'enemy'] as const) {
    const value = (raw as Record<string, unknown>)[side] as Partial<ArmyStrategy> | undefined;
    if (typeof value !== 'object' || value === null || !isStrategyId(value.id)) continue;
    strategies[side] = { id: value.id, guards: clampGuards(value.guards), ...(value.custom === true && { custom: true }) };
  }
  return Object.keys(strategies).length ? strategies : undefined;
}

/** 部隊に使える兵種 */
const UNIT_TYPES: readonly UnitType[] = ['spear', 'cavalry', 'archer'];

/**
 * 保存した軍が、読み込める形か。
 * 1 部隊以上で、どの部隊にも ID（同じ軍の中で重ならない）・兵種・位置（有限の数）・経路がある。
 * 青と赤で同じ検査をする（docs/decisions/0009-free-armies.md）
 */
function validArmy(army: unknown): army is ArmySetup {
  const units = (army as ArmySetup | undefined)?.units;
  return Array.isArray(units) && units.length > 0 && units.every((unit) =>
    typeof unit === 'object' && unit !== null && typeof unit.id === 'string' && UNIT_TYPES.includes(unit.type) &&
    Array.isArray(unit.path) && Number.isFinite(unit.pos?.x) && Number.isFinite(unit.pos?.y)) &&
    new Set(units.map((unit) => unit.id)).size === units.length;
}

/** 部隊を、今の画面で扱える形にそろえる（normalizePlan の説明を参照） */
function normalizeUnits(units: UnitSetup[]): void {
  for (const unit of units) {
    const legacy = typeof unit.commanderId === 'string' && Object.hasOwn(LEGACY_COMMANDER_TRAITS, unit.commanderId)
      ? LEGACY_COMMANDER_TRAITS[unit.commanderId]
      : undefined;
    // 前の版の個性「持ち場」が「本陣の前」の部隊は、作戦「守勢」にする（#126）。保存した作戦があれば、そちらを使う
    const legacyPost = typeof unit.traits === 'object' && unit.traits !== null && (unit.traits as Record<string, unknown>).post === 'base';
    const operation = isOperation(unit.operation) ? unit.operation : legacyPost ? 'defense' : legacy?.operation;
    if (operation && operation !== DEFAULT_OPERATION) unit.operation = operation;
    else delete unit.operation;
    if (unit.operation || !isObjective(unit.objective) || unit.objective === DEFAULT_OBJECTIVE) delete unit.objective;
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
}

/**
 * 前の版（v2）の保存データ：部隊の位置を、10 マスの盤面から今の盤面へ移す（#203。プリセットと同じ決まり）。
 * 赤の編制の形が崩れていれば移さない（normalizePlan が、選んでいたプリセットの写しにする）
 */
function migratePreviousPlan(plan: PlayerPlan): PlayerPlan {
  const fit = (army: ArmySetup) => fitArmy(army, PREVIOUS_FIELD_SIZE, DEFAULT_CONFIG.fieldSize);
  return normalizePlan({ ...plan, army: fit(plan.army), ...(validArmy(plan.enemy) && { enemy: fit(plan.enemy) }) });
}

/** ダメージ方式の表示名（選択欄の順） */
export const DAMAGE_MODE_NAMES: Readonly<Record<DamageMode, string>> = Object.freeze({
  split: '接敵中の敵に分ける', all: '接敵中の全員へ', single: '1 部隊だけへ',
});

/** 選べるダメージ方式 */
export const DAMAGE_MODES: readonly DamageMode[] = Object.freeze(Object.keys(DAMAGE_MODE_NAMES) as DamageMode[]);

export type PlanParseResult = { ok: true; plan: PlayerPlan } | { ok: false; error: string };

/**
 * 文字列（今の版の保存データと同じ JSON）から、編成を読む（#208）。「編成を貼り付け」と、保存データの読み込み（loadPlan）で使う。
 * 貼り付け（strict）では、赤の編制がないか、ダメージ方式が読めなければ、読めないことにする（黙って補うと、渡した編成と違う対戦になるため）。
 * 保存データの読み込み（strict: false）では、前と同じく、赤の編制がなければプリセットの写しにし、ダメージ方式は既定にそろえる
 */
export function parsePlan(text: string, { strict = true } = {}): PlanParseResult {
  if (!text.trim()) return { ok: false, error: '貼り付けた文字列が空です。' };
  let plan: unknown;
  try {
    plan = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSON として読めません。「編成をコピー」でコピーした文字列を、そのまま貼り付けてください。' };
  }
  if (typeof plan !== 'object' || plan === null) return { ok: false, error: '編成の形をしていません。' };
  const raw = plan as Partial<PlayerPlan>;
  if (!validArmy(raw.army)) return { ok: false, error: '味方の部隊がないか、部隊の形が崩れています。' };
  if (strict && !validArmy(raw.enemy)) return { ok: false, error: '敵の部隊がないか、部隊の形が崩れています。' };
  if (strict && !DAMAGE_MODES.includes(raw.damageMode as DamageMode)) return { ok: false, error: 'ダメージ方式が読めません。' };
  return { ok: true, plan: normalizePlan(raw as PlayerPlan) };
}

/** 編成を、貼り付けて読める文字列（保存データと同じ JSON）にする（#208） */
export function serializePlan(plan: PlayerPlan): string {
  return JSON.stringify(plan);
}

export function loadPlan(): PlayerPlan {
  // 新しい版から順に読み、読めた版で読み込む。青の編制も、赤と同じ検査をする。形が崩れていれば、旧版の保存データか初期状態にする
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = parsePlan(raw, { strict: false });
      if (parsed.ok) return parsed.plan;
    }
  } catch {
    /* 旧版の保存データがあれば読み込む */
  }
  try {
    const raw = localStorage.getItem(PREVIOUS_STORAGE_KEY);
    if (raw) {
      const plan = JSON.parse(raw) as PlayerPlan;
      if (validArmy(plan?.army)) return migratePreviousPlan(plan);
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
    localStorage.setItem(STORAGE_KEY, serializePlan(plan));
  } catch {
    /* 保存できなくても続行 */
  }
}
