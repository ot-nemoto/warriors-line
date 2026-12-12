import './style.css';
import { EPS } from '../core/config';
import { dist, initialHeading } from '../core/geometry';
import { runBattle, type BattleEvent } from '../core/simulation';
import type { OrderIntent } from '../core/commander';
import type { BattleSetup, Frame, Reaction, Side, UnitSetup, UnitType, Vec } from '../core/types';
import { deployRange, validateArmy } from '../core/validate';
import { resolveTraits, TRAIT_IDS, TRAITS, traitLevelInfo, traitLevels, type TraitId, type TraitLevel } from '../core/traits';
import {
  DEFAULT_OBJECTIVE, DEFAULT_OPERATION, isObjective, isOperation, OBJECTIVE_IDS, OBJECTIVES, OPERATION_IDS, OPERATIONS, resolveObjective, resolveOperation,
} from '../core/operations';
import { aimLabel } from '../data/aims';
import { COMMANDERS, GENERAL_ID, traitInEffect, traitMark } from '../data/commanders';
import { getPreset, PRESETS } from '../data/presets';
import { drawBattleAlert, drawBattleRipple, drawSightRange, drawUnitRanges, drawField, drawUnit, fieldLegend, setupCanvas, SIDE_COLOR, TYPE_NAME, VIEW, View } from './render';
import { showRules, traitLevelNote } from './rules';
import {
  armiesFor, configFor, defaultPlan, FIELD_LINE_KEYS, freeDeployPoint, loadFieldLines, loadPlan, newUnitId, presetArmy,
  saveFieldLines, savePlan, type FieldLineVisibility, type PlayerPlan,
} from './state';

const app = document.getElementById('app')!;
const rulesPage = document.createElement('main');
rulesPage.className = 'rules-page';
rulesPage.hidden = true;
app.after(rulesPage);
const RULES_LINK = '<a class="game-rules-link" href="#/rules">仕様・動作の確認</a>';
let plan: PlayerPlan = loadPlan();
const fieldLines = loadFieldLines();
const FIELD_LINE_LABELS: Record<keyof FieldLineVisibility, string> = {
  reaction: '反応する距離',
  movement: '味方の進入制限',
  combat: '戦闘範囲・交戦中',
  sight: '索敵範囲（選んだ部隊）',
  ripple: '狼煙の波紋',
};

function fieldLineControls(inBattle = false): string {
  return `<fieldset class="field-line-controls">
    <legend>表示する線</legend>
    ${FIELD_LINE_KEYS.filter((key) => inBattle || key !== 'ripple').map((key) => `<label>
      <input type="checkbox" name="field-line-${key}" ${fieldLines[key] ? 'checked' : ''}>
      ${FIELD_LINE_LABELS[key]}
    </label>`).join('')}
  </fieldset>`;
}

function bindFieldLineControls(redraw: () => void): void {
  for (const key of FIELD_LINE_KEYS) {
    const input = app.querySelector<HTMLInputElement>(`[name="field-line-${key}"]`);
    input?.addEventListener('change', () => {
      fieldLines[key] = input.checked;
      saveFieldLines(fieldLines);
      redraw();
    });
  }
}

const REACTION_LABEL: Record<Reaction, string> = { advance: '進む', hold: '止まる', retreat: '引く', pass: '通り抜ける' };
const unitLabel = (unit: UnitSetup, index: number) => `${index + 1} ${TYPE_NAME[unit.type]}`;
/** 部隊の索敵範囲（マス。個性「索敵」） */
const sightRangeOf = (unit: UnitSetup, cfg: { sightRange: Readonly<Record<string, number>> }) => cfg.sightRange[resolveTraits(unit.traits).sight];
/** 盤面の駒に付ける印（動き方の目立つ作戦・個性。traitMark） */
const commanderMark = (unit: UnitSetup) => traitMark(resolveTraits(unit.traits), resolveOperation(unit.operation));
/** 開戦前の向き：敵陣の側 */
const startHeading = (unit: UnitSetup, side: Side) => initialHeading(unit.pos, [], side);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// ============================================================
// 設定画面
// ============================================================
function showSetup(replay?: ReturnType<typeof createReplay>): void {
  const cfg = configFor(plan);
  const view = new View(cfg);
  const SIDES: readonly Side[] = ['player', 'enemy'];
  const SIDE_NAME: Record<Side, string> = { player: '味方（青）', enemy: '敵（赤）' };
  /** タブは、軍ごとに 1 つ（戦闘のルールは、タブの外に常に出す） */
  const setupTabs: Record<Side, string> = { player: '味方部隊', enemy: '敵部隊' };
  /** 軍 side の編制。青と赤は、同じ処理で同じように変えられる（docs/decisions/0009-free-armies.md） */
  const armyOf = (side: Side) => (side === 'player' ? plan.army : plan.enemy);
  const firstUnit = (side: Side) => new Set(armyOf(side).units.slice(0, 1).map((unit) => unit.id));
  /** 軍ごとの、選択中の部隊の ID（タブを切り替えても残る） */
  const selected: Record<Side, Set<string>> = { player: firstUnit('player'), enemy: firstUnit('enemy') };
  let activeTab: Side = 'player';
  let drag:
    | null
    | { kind: 'move'; side: Side; last: Vec }
    | { kind: 'box'; side: Side; from: Vec; to: Vec } = null;
  const setupListeners = new AbortController();
  let errors: string[] = [];
  /** 軍ごとの、プリセットの選択欄で選んでいるプリセット（欄を作り直しても戻らないように） */
  const presetChoice: Record<Side, string> = { player: plan.presetId, enemy: plan.presetId };

  app.innerHTML = `
    <h1>自動配置戦略ゲーム（試作）— 設定</h1>
    ${RULES_LINK}
    <div class="layout setup-layout">
      <div class="game-board" style="width:${view.size}px">
        ${fieldLineControls()}
        <canvas id="field"></canvas>
        <p class="hint" id="hint"></p>
        <p class="hint">${fieldLegend(cfg)}</p>
      </div>
      <div class="panel" id="panel">
        <section class="unit-panel">
          <h2>対戦の準備</h2>
          <div class="setup-actions">
            <button type="button" id="start" class="primary">戦闘開始</button>
            <button type="button" id="reset">初期状態に戻す</button>
          </div>
          <div id="setup-errors" role="alert"></div>
          <div class="match-settings">
            <h3>戦闘のルール</h3>
            <p class="small">両軍に共通です。</p>
            <label>ダメージ方式
              <select id="dmg">
                <option value="all">接敵中の全員へ</option>
                <option value="single">1 部隊だけへ</option>
              </select>
            </label>
            <div class="match-ripple">
              <label for="ripple-radius">狼煙の最大半径</label>
              <input type="range" id="ripple-radius" min="0" max="${cfg.fieldSize}" step="0.1">
              <output id="ripple-radius-value" for="ripple-radius"></output>
              <p class="small">0マスにすると狼煙を無効にできます。</p>
            </div>
          </div>
          <h3 class="army-heading" id="army-heading">両軍の部隊</h3>
          <p class="small">決めるのは、両軍の部隊の数・兵種・配置・作戦・目標・個性です。青（味方）と赤（敵）は同じように変えられます。戦闘が始まると、全部隊が同じ武将の判断で動き、作戦が攻勢（既定）なら敵の本陣を（目標を選べば、敵の本陣の周りの地点を経由して）目指し、守勢なら自軍の本陣の前を守ります。</p>
          <div class="setup-tabs" role="tablist" aria-labelledby="army-heading">
            ${SIDES.map((key) => `<button type="button" role="tab" id="tab-${key}" data-setup-tab="${key}"
              aria-controls="setup-${key}">${setupTabs[key]}</button>`).join('')}
          </div>
          ${SIDES.map((side) => `<div id="setup-${side}" class="army-controls" data-side="${side}" role="tabpanel" aria-labelledby="tab-${side}" hidden></div>`).join('')}
        </section>
      </div>
    </div>`;
  const canvas = document.getElementById('field') as HTMLCanvasElement;
  const ctx = setupCanvas(canvas, view);
  canvas.style.height = '';
  const panel = document.getElementById('panel')!;
  if (replay) {
    const { history } = replay;
    panel.append(history.section);
    history.renderThrough(replay.result.frames.length - 1);
    history.callbacks.filter = undefined;
    history.callbacks.seek = (step, unit) => {
      setupListeners.abort();
      showBattle(replay, { step, unit });
    };
  }
  const controlsOf = (side: Side) => document.getElementById(`setup-${side}`)!;
  const hint = document.getElementById('hint')!;
  bindFieldLineControls(draw);
  window.addEventListener('resize', draw, { signal: setupListeners.signal });

  const hitUnit = (p: Vec, units: UnitSetup[]) =>
    [...units].reverse().find((unit) => dist(unit.pos, p) <= cfg.unitDiameter / 2);
  const selectedUnits = (side: Side) => armyOf(side).units.filter((unit) => selected[side].has(unit.id));

  /** 軍 side の部隊 unit だけを選び、その軍のタブを開く */
  function selectOnly(side: Side, unit: UnitSetup): void {
    drag = null;
    selected[side].clear();
    selected[side].add(unit.id);
    activeTab = side;
  }

  /**
   * 軍ごとの、部隊の追加・削除などの操作で出たエラー（押したボタンのすぐ下に出す）。
   * 一度描いたら消す（次に欄を描き直したとき＝次の操作で消え、読み上げも繰り返さない）
   */
  let actionError: { side: Side; message: string } | undefined;

  const commit = () => {
    savePlan(plan);
    errors = [];
    actionError = undefined;
    renderPanel();
    draw();
  };

  function draw(): void {
    drawField(ctx, view, ['player', 'enemy']);
    const side = activeTab;
    for (const s of SIDES) for (const u of armyOf(s).units) drawUnitRanges(ctx, view, u.pos, fieldLines);
    if (fieldLines.sight) for (const u of selectedUnits(side)) drawSightRange(ctx, view, u.pos, sightRangeOf(u, cfg));
    for (const s of ['enemy', 'player'] as const) {
      for (const u of armyOf(s).units) {
        drawUnit(ctx, view, u.pos, startHeading(u, s), s, u.type, cfg.unitStrength, {
          selected: side === s && selected[s].has(u.id),
          commanderMark: commanderMark(u),
        });
      }
    }
    if (drag?.kind === 'box') {
      const a = view.toScreen(drag.from);
      const b = view.toScreen(drag.to);
      ctx.strokeStyle = '#333';
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
      ctx.setLineDash([]);
    }
    hint.textContent = '青・赤とも、ドラッグで配置を移動できます。Shift＋クリックか、枠で囲むと複数の部隊を選べます（枠は、囲み始めた側の陣地の軍の部隊を選びます）。';
  }

  /** 軍 side の選択中の部隊をまとめて delta だけ動かす（配置範囲内に収め、同じ軍のほかの部隊と重なるなら動かさない） */
  function tryMoveSelected(side: Side, delta: Vec): void {
    const { yMin, yMax } = deployRange(side, cfg);
    const sel = selectedUnits(side);
    let dx = delta.x;
    let dy = delta.y;
    for (const u of sel) {
      dx = Math.min(Math.max(dx, -u.pos.x), cfg.fieldSize - u.pos.x);
      dy = Math.min(Math.max(dy, yMin - u.pos.y), yMax - u.pos.y);
    }
    const moved = sel.map((u) => ({ x: u.pos.x + dx, y: u.pos.y + dy }));
    const others = armyOf(side).units.filter((u) => !selected[side].has(u.id));
    for (const p of moved)
      for (const o of others)
        if (Math.hypot(p.x - o.pos.x, p.y - o.pos.y) < cfg.unitDiameter - EPS) return;
    sel.forEach((u, i) => (u.pos = moved[i]));
  }

  const fieldPoint = (ev: PointerEvent): Vec => {
    const r = canvas.getBoundingClientRect();
    return view.toField({ x: (ev.clientX - r.left) * view.size / r.width, y: (ev.clientY - r.top) * view.size / r.height });
  };

  canvas.addEventListener('pointerdown', (ev) => {
    if (!ev.isPrimary || ev.button !== 0) return;
    canvas.setPointerCapture(ev.pointerId);
    const p = fieldPoint(ev);
    const hit = SIDES.map((side) => ({ side, unit: hitUnit(p, armyOf(side).units) })).find((h) => h.unit);
    if (hit?.unit) {
      const { side, unit } = hit;
      const sel = selected[side];
      if (ev.shiftKey && activeTab === side) {
        if (sel.has(unit.id)) sel.delete(unit.id);
        else sel.add(unit.id);
      } else if (activeTab !== side || !sel.has(unit.id)) {
        sel.clear();
        sel.add(unit.id);
      }
      activeTab = side;
      drag = sel.has(unit.id) ? { kind: 'move', side, last: p } : null;
    } else {
      // 枠で選ぶのは、囲み始めた側の陣地（盤面の上半分なら赤、下半分なら青）の軍の部隊。
      // その軍のタブを開く（見えていない軍の選択が、知らないうちに消えないように）
      const side: Side = p.y > cfg.fieldSize / 2 ? 'enemy' : 'player';
      if (!(ev.shiftKey && activeTab === side)) selected[side].clear();
      activeTab = side;
      drag = { kind: 'box', side, from: p, to: p };
    }
    renderPanel();
    draw();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!ev.isPrimary || !drag) return;
    const p = fieldPoint(ev);
    if (drag.kind === 'move') {
      tryMoveSelected(drag.side, { x: p.x - drag.last.x, y: p.y - drag.last.y });
      drag.last = p;
    } else {
      drag.to = p;
    }
    draw();
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (!ev.isPrimary || !drag) return;
    if (drag.kind === 'box') {
      const { side } = drag;
      const x0 = Math.min(drag.from.x, drag.to.x), x1 = Math.max(drag.from.x, drag.to.x);
      const y0 = Math.min(drag.from.y, drag.to.y), y1 = Math.max(drag.from.y, drag.to.y);
      for (const u of armyOf(side).units)
        if (u.pos.x >= x0 && u.pos.x <= x1 && u.pos.y >= y0 && u.pos.y <= y1) selected[side].add(u.id);
    }
    drag = null;
    commit();
  });
  canvas.addEventListener('pointercancel', (ev) => {
    if (!ev.isPrimary || !drag) return;
    drag = null;
    commit();
  });

  function unitGrid(units: UnitSetup[], side: Side, isSelected: (unit: UnitSetup) => boolean): string {
    return `<div class="unit-grid" data-side="${side}" role="group" aria-label="${side === 'enemy' ? '敵部隊を選択' : '味方部隊を選択'}">
      ${units.map((unit, index) => `<button type="button" data-select-unit="${index}" aria-pressed="${isSelected(unit)}">
        <span class="swatch" style="background:${SIDE_COLOR[side]}"></span>
        ${unitLabel(unit, index)}${commanderMark(unit) ? `<span class="unit-grid-mark">${esc(commanderMark(unit)!)}</span>` : ''}</button>`).join('')}
    </div>`;
  }

  /** 選んだ部隊の値がそろっていればその値、異なれば undefined */
  function sharedValue<T>(units: UnitSetup[], value: (unit: UnitSetup) => T): T | undefined {
    const first = value(units[0]);
    return units.every((unit) => value(unit) === first) ? first : undefined;
  }

  /** セグメントボタンの 1 つの選択肢 */
  interface Segment { value: string; label: string; title?: string; isDefault?: boolean }

  /**
   * 兵種・個性の段階を選ぶセグメントボタン（全選択肢を横に並べ、選んだものを強調する）。
   * field は、兵種なら 'type'、個性ならその個性の ID。矢印キーで前後の選択肢へ移れる。
   * 複数の部隊で値が異なるとき（current が undefined）は、どれも選ばず「部隊ごとに異なる」と添える
   */
  function segmented(labelId: string, field: string, entries: Segment[], current: string | undefined): string {
    const buttons = entries.map(({ value, label, title, isDefault }, index) => {
      const checked = value === current;
      const focusable = checked || (current === undefined && index === 0);
      return `<button type="button" role="radio" class="segment${isDefault ? ' is-default' : ''}"
        data-field="${esc(field)}" data-value="${esc(value)}" aria-checked="${checked}" tabindex="${focusable ? 0 : -1}"
        ${title ? `title="${esc(title)}"` : ''}>${esc(label)}</button>`;
    }).join('');
    // 値がそろっていないことは、スクリーンリーダーにも伝える（aria-describedby）
    const mixed = current === undefined;
    return `<div class="segmented" role="radiogroup" aria-labelledby="${labelId}"${mixed ? ` aria-describedby="${labelId}-mixed"` : ''}>${buttons}</div>
      ${mixed ? `<span class="small segment-mixed" id="${labelId}-mixed">部隊ごとに異なる</span>` : ''}`;
  }

  /** 軍 side のタブの中身：部隊の一覧・追加と削除・プリセットの読み込み・選んだ部隊の兵種と個性 */
  function renderArmyControls(side: Side): void {
    const army = armyOf(side).units;
    const units = selectedUnits(side);
    const target = units.length === 1 ? unitLabel(units[0], army.indexOf(units[0])) : `${units.length} 部隊`;
    controlsOf(side).innerHTML = `
      ${unitGrid(army, side, (unit) => selected[side].has(unit.id))}
      <div class="army-actions">
        <button type="button" data-army-action="add">部隊を追加</button>
        <button type="button" data-army-action="remove"${units.length > 0 && units.length < army.length ? '' : ' disabled'}>選んだ部隊を削除</button>
      </div>
      ${actionError?.side === side ? `<ul class="errors" role="alert"><li>${esc(actionError.message)}</li></ul>` : ''}
      <div class="army-preset">
        <label for="${side}-preset">プリセット</label>
        <select id="${side}-preset">${PRESETS.map((p) => `<option value="${p.id}"${p.id === presetChoice[side] ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <button type="button" data-army-action="preset">読み込む</button>
      </div>
      ${units.length ? `<div class="unit-properties">
        <p class="small unit-target">${esc(target)}を選択中${units.length > 1 ? '（まとめて変えられます）' : ''}</p>
        <div class="setting-row"><span class="setting-name" id="${side}-type">兵種</span>
          ${segmented(`${side}-type`, 'type', (Object.keys(TYPE_NAME) as UnitType[]).map((type) => ({ value: type, label: TYPE_NAME[type] })), sharedValue(units, (unit) => unit.type))}
        </div>
        ${operationControl(units, side)}
        ${objectiveControl(units, side)}
        ${traitControls(units, side)}
      </div>` : '<p class="small">部隊を選ぶと、兵種・作戦・目標・個性を変えられます。</p>'}`;
  }

  /** 部隊の個性の段階（指定がなければ既定の段階） */
  const traitLevelOf = <T extends TraitId>(unit: UnitSetup, id: T): TraitLevel<T> => resolveTraits(unit.traits)[id];

  /** 部隊の作戦と個性の組み合わせで、個性 id が効くか（traitInEffect） */
  const traitApplies = (unit: UnitSetup, id: TraitId) => traitInEffect(resolveTraits(unit.traits), resolveOperation(unit.operation), id);

  /** 効く条件のある個性の、条件の説明 */
  const TRAIT_CONDITION: Partial<Record<TraitId, string>> = {
    protect: '作戦が「守勢」の部隊',
    engage: '作戦が「攻勢」の部隊',
  };

  /** 選んだ部隊の作戦の選択欄（個性とは別の欄）。prefix は、軍ごとの欄で id を分けるため */
  function operationControl(units: UnitSetup[], prefix: string): string {
    const current = sharedValue(units, (unit) => resolveOperation(unit.operation));
    const options: Segment[] = OPERATION_IDS.map((id) => ({
      value: id, label: OPERATIONS[id].name, title: `${OPERATIONS[id].name}${id === DEFAULT_OPERATION ? '（既定）' : ''}`, isDefault: id === DEFAULT_OPERATION,
    }));
    return `<div class="setting-row operation-control"><span class="setting-name" id="${prefix}-operation">作戦</span>
      ${segmented(`${prefix}-operation`, 'operation', options, current)}
      <p class="small trait-description">${current === undefined ? '軍として、武将ごとに攻勢か守勢かを決める。' : `<strong>${esc(OPERATIONS[current].name)}</strong>：${esc(OPERATIONS[current].description)}`}</p>
    </div>`;
  }

  /**
   * 選んだ部隊の目標の選択欄（作戦のすぐ下。#148）。目標は攻勢の部隊だけに効くので、選んだ部隊が全部攻勢のときだけ選べる。
   * prefix は、軍ごとの欄で id を分けるため
   */
  function objectiveControl(units: UnitSetup[], prefix: string): string {
    const offense = units.every((unit) => resolveOperation(unit.operation) === 'offense');
    if (!offense) {
      return `<div class="setting-row objective-control is-inactive"><span class="setting-name">目標</span>
        <p class="small trait-applies">目標は、作戦が「攻勢」の部隊だけに選べます。</p>
      </div>`;
    }
    const current = sharedValue(units, (unit) => resolveObjective(unit.objective));
    const options: Segment[] = OBJECTIVE_IDS.map((id) => ({
      value: id, label: OBJECTIVES[id].name, title: `${OBJECTIVES[id].name}${id === DEFAULT_OBJECTIVE ? '（既定）' : ''}`, isDefault: id === DEFAULT_OBJECTIVE,
    }));
    // 個性「交戦」が敵の部隊は、目標の敵が見えないあいだ今の列のまま真っすぐ進むので、目標の地点を使わない
    const engaging = units.filter((unit) => traitLevelOf(unit, 'engage') !== 'base').length;
    const note = engaging === 0 ? ''
      : `${engaging === units.length ? (units.length > 1 ? '選んだ部隊' : 'この部隊') : `選んだ部隊のうち ${engaging} 部隊`}は、個性「交戦」が本陣ではないので、目標の地点を使いません。`;
    return `<div class="setting-row objective-control"><span class="setting-name" id="${prefix}-objective">目標</span>
      ${segmented(`${prefix}-objective`, 'objective', options, current)}
      ${note ? `<p class="small trait-applies">${esc(note)}</p>` : ''}
      <p class="small trait-description">敵の本陣のどこから攻め込むか（地点は敵の本陣から 2 マス。左右は画面の左右）。${current === undefined ? '' : `<strong>${esc(OBJECTIVES[current].name)}</strong>：${esc(OBJECTIVES[current].description)}`}</p>
    </div>`;
  }

  /** 選んだ部隊に、個性が効くかどうかの注記。効かない部隊だけなら、選択欄を薄くする */
  function traitApplicability(units: UnitSetup[], id: TraitId): { inactive: boolean; note: string } {
    const condition = TRAIT_CONDITION[id];
    if (condition === undefined) return { inactive: false, note: '' };
    const applying = units.filter((unit) => traitApplies(unit, id)).length;
    if (applying === units.length) return { inactive: false, note: `効くのは${condition}。` };
    if (applying === 0) return { inactive: true, note: `${units.length > 1 ? '選んだ部隊' : 'この部隊'}には効きません（効くのは${condition}）。` };
    return { inactive: false, note: `選んだ部隊のうち、${applying} 部隊にだけ効きます（効くのは${condition}）。` };
  }

  /** 選んだ部隊の個性の選択欄。prefix は、軍ごとの欄で id を分けるため */
  function traitControls(units: UnitSetup[], prefix: string): string {
    return `<fieldset class="trait-controls">
      <legend>個性</legend>
      ${TRAIT_IDS.map((id) => {
        const trait = TRAITS[id];
        const current = sharedValue(units, (unit) => traitLevelOf(unit, id));
        const { inactive, note } = traitApplicability(units, id);
        const levels: Segment[] = traitLevels(id).map((level) => {
          const note = traitLevelNote(id, level, cfg);
          const name = traitLevelInfo(id, level).name;
          const isDefault = level === trait.defaultLevel;
          return { value: level, label: name, title: `${name}${isDefault ? '（既定）' : ''}${note ? `（${note}）` : ''}`, isDefault };
        });
        return `<div class="trait-control setting-row${inactive ? ' is-inactive' : ''}">
          <span class="setting-name" id="${prefix}-trait-${id}">${esc(trait.name)}</span>
          ${segmented(`${prefix}-trait-${id}`, id, levels, current)}
          ${note ? `<p class="small trait-applies">${esc(note)}</p>` : ''}
          <p class="small trait-description">${esc(trait.description)}${current === undefined ? '' : ` <strong>${esc(traitLevelInfo(id, current).name)}${traitLevelNote(id, current, cfg) ? `（${esc(traitLevelNote(id, current, cfg))}）` : ''}</strong>：${esc(traitLevelInfo(id, current).description)}`}</p>
        </div>`;
      }).join('')}
    </fieldset>`;
  }

  function renderPanel(): void {
    for (const key of SIDES) {
      const active = activeTab === key;
      const tab = panel.querySelector<HTMLButtonElement>(`#tab-${key}`)!;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panel.querySelector<HTMLElement>(`#setup-${key}`)!.hidden = !active;
    }
    for (const side of SIDES) renderArmyControls(side);
    actionError = undefined;
    panel.querySelector('#setup-errors')!.innerHTML = errors.length
      ? `<ul class="errors">${errors.map((error) => `<li>${esc(error)}</li>`).join('')}</ul>`
      : '';
  }

  function switchTab(tab: Side): void {
    activeTab = tab;
    drag = null;
    renderPanel();
    draw();
    panel.querySelector<HTMLButtonElement>(`#tab-${tab}`)?.focus({ preventScroll: true });
  }

  const tablist = panel.querySelector('[role="tablist"]')!;
  tablist.addEventListener('click', (ev) => {
    const tab = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-setup-tab]');
    if (tab) switchTab(tab.dataset.setupTab as Side);
  });
  tablist.addEventListener('keydown', (event) => {
    const ev = event as KeyboardEvent;
    const index = SIDES.indexOf(activeTab);
    let next: number;
    switch (ev.key) {
      case 'ArrowLeft': next = (index + SIDES.length - 1) % SIDES.length; break;
      case 'ArrowRight': next = (index + 1) % SIDES.length; break;
      case 'Home': next = 0; break;
      case 'End': next = SIDES.length - 1; break;
      default: return;
    }
    ev.preventDefault();
    switchTab(SIDES[next]);
  });

  const NO_ROOM = '配置範囲に空きがないので、部隊を追加できません。';

  /** 軍 side に部隊を足す（配置範囲の空いた位置に槍隊を置く）。空きがなければ足さずに undefined を返す */
  function addUnit(side: Side): UnitSetup | undefined {
    const army = armyOf(side);
    const pos = freeDeployPoint(army, side, cfg);
    if (!pos) return undefined;
    const unit: UnitSetup = { id: newUnitId(army), type: 'spear', pos, path: [], reaction: 'advance', commanderId: GENERAL_ID };
    army.units.push(unit);
    return unit;
  }

  /** 部隊の追加・削除・プリセットの読み込み。両軍で同じ処理を使う */
  function runArmyAction(side: Side, action: string): void {
    const army = armyOf(side);
    let message: string | undefined;
    if (action === 'add') {
      const unit = addUnit(side);
      if (unit) selectOnly(side, unit);
      else message = NO_ROOM;
    } else if (action === 'remove') {
      if (!selected[side].size || selected[side].size >= army.units.length) return;
      army.units = army.units.filter((unit) => !selected[side].has(unit.id));
      selected[side] = firstUnit(side);
    } else if (action === 'preset') {
      const presetId = presetChoice[side];
      if (!confirm(`${SIDE_NAME[side]}の部隊を、プリセット（${getPreset(presetId).name}）に置き換えますか？`)) return;
      const loaded = presetArmy(presetId, side, cfg.fieldSize);
      if (side === 'player') plan.army = loaded;
      else plan.enemy = loaded;
      plan.presetId = presetId;
      selected[side] = firstUnit(side);
    } else return;
    activeTab = side;
    commit();
    // 今回の操作で出たエラーだけを出す（前の操作のエラーは commit で消える）
    if (message) {
      actionError = { side, message };
      renderPanel();
    }
    // 作り直した欄の、押したボタン（押せなくなっていれば「追加」）にフォーカスを戻す
    const container = controlsOf(side);
    (container.querySelector<HTMLButtonElement>(`[data-army-action="${action}"]:not(:disabled)`)
      ?? container.querySelector<HTMLButtonElement>('[data-army-action="add"]'))?.focus({ preventScroll: true });
  }

  /**
   * 軍 side の選んだ部隊の兵種（field が 'type'）か作戦（field が 'operation'）か目標（field が 'objective'）か個性（field が個性の ID）を、value にそろえる。
   * 欄を作り直したあと、押したボタンにフォーカスを戻す
   */
  function setField(side: Side, field: string, value: string): void {
    const units = selectedUnits(side);
    if (!units.length) return;
    if (field === 'type') {
      if (!Object.hasOwn(TYPE_NAME, value)) return;
      for (const unit of units) unit.type = value as UnitType;
    } else if (field === 'operation') {
      if (!isOperation(value)) return;
      for (const unit of units) {
        if (value === DEFAULT_OPERATION) delete unit.operation;
        else unit.operation = value;
        // 目標は攻勢の部隊だけに効くので、守勢にしたら外す（#148）
        if (value !== 'offense') delete unit.objective;
      }
    } else if (field === 'objective') {
      if (!isObjective(value)) return;
      for (const unit of units) {
        if (value === DEFAULT_OBJECTIVE) delete unit.objective;
        else unit.objective = value;
      }
    } else if (Object.hasOwn(TRAITS, field) && Object.hasOwn(TRAITS[field as TraitId].levels, value)) {
      for (const unit of units) unit.traits = { ...unit.traits, [field]: value };
    } else return;
    commit();
    controlsOf(side).querySelector<HTMLButtonElement>(`[data-field="${CSS.escape(field)}"][data-value="${CSS.escape(value)}"]`)
      ?.focus({ preventScroll: true });
  }

  for (const side of SIDES) {
    const container = controlsOf(side);
    container.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement;
      const action = target.closest<HTMLButtonElement>('[data-army-action]')?.dataset.armyAction;
      if (action) {
        runArmyAction(side, action);
        return;
      }
      const segment = target.closest<HTMLButtonElement>('[data-field][data-value]');
      if (segment) {
        setField(side, segment.dataset.field!, segment.dataset.value!);
        return;
      }
      const button = target.closest<HTMLButtonElement>('[data-select-unit]');
      if (!button) return;
      const unit = armyOf(side).units[Number(button.dataset.selectUnit)];
      // Shift を押しながらなら選択に加える・外す
      if ((ev as MouseEvent).shiftKey) {
        if (selected[side].has(unit.id)) selected[side].delete(unit.id);
        else selected[side].add(unit.id);
      } else {
        selectOnly(side, unit);
      }
      renderPanel();
      draw();
      container.querySelector<HTMLButtonElement>(`[data-select-unit="${button.dataset.selectUnit}"]`)?.focus({ preventScroll: true });
    });
    // セグメントボタンの中は、矢印キーで前後の選択肢へ移り、それを選ぶ（ラジオボタンと同じ）
    container.addEventListener('keydown', (event) => {
      const ev = event as KeyboardEvent;
      const segment = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-field][data-value]');
      // Alt＋← などのブラウザの操作は、そのままにする
      if (!segment || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[ev.key];
      if (step === undefined) return;
      ev.preventDefault();
      const siblings = [...segment.parentElement!.querySelectorAll<HTMLButtonElement>('[data-value]')];
      const next = siblings[(siblings.indexOf(segment) + step + siblings.length) % siblings.length];
      setField(side, next.dataset.field!, next.dataset.value!);
    });
    container.addEventListener('change', (ev) => {
      // 選択欄は、プリセットの欄だけ（兵種・個性はセグメントボタン）
      const control = ev.target;
      if (control instanceof HTMLSelectElement && control.id === `${side}-preset`) presetChoice[side] = control.value;
    });
  }

  const damage = panel.querySelector<HTMLSelectElement>('#dmg')!;
  const rippleRadius = panel.querySelector<HTMLInputElement>('#ripple-radius')!;
  const rippleValue = panel.querySelector<HTMLOutputElement>('#ripple-radius-value')!;
  function renderMatchSettings(): void {
    damage.value = plan.damageMode;
    rippleRadius.value = String(configFor(plan).battleRippleRadius);
    rippleValue.value = `${rippleRadius.value} マス`;
  }
  damage.addEventListener('change', () => {
    plan.damageMode = damage.value as PlayerPlan['damageMode'];
    commit();
  });
  rippleRadius.addEventListener('input', () => {
    plan.battleRippleRadius = rippleRadius.valueAsNumber;
    rippleValue.value = `${rippleRadius.value} マス`;
  });
  rippleRadius.addEventListener('change', () => savePlan(plan));

  panel.querySelector('#start')!.addEventListener('click', () => {
    // 両軍とも 1 部隊以上なら、部隊の数は問わない（このゲームは検証のための試作。0009）
    errors = SIDES.flatMap((side) => [
      ...(armyOf(side).units.length ? [] : [`${SIDE_NAME[side]}の部隊が 1 部隊もありません。`]),
      ...validateArmy(armyOf(side), side, configFor(plan), COMMANDERS).map((error) => `${SIDE_NAME[side]}：${error}`),
    ]);
    if (errors.length) {
      renderPanel();
      return;
    }
    savePlan(plan);
    setupListeners.abort();
    showBattle();
  });
  panel.querySelector('#reset')!.addEventListener('click', () => {
    if (!confirm('両軍の部隊の配置と個性、戦闘のルールを初期状態に戻しますか？')) return;
    plan = defaultPlan();
    for (const side of SIDES) {
      selected[side] = firstUnit(side);
      presetChoice[side] = plan.presetId;
    }
    activeTab = 'player';
    renderMatchSettings();
    commit();
  });
  renderMatchSettings();

  renderPanel();
  draw();
}

// ============================================================
// 戦闘画面
// ============================================================
const REASON_LABEL = { goal: '本陣到達', annihilation: '全滅', timeout: '時間切れ（残り総兵数で判定）' } as const;
const WINNER_LABEL = { player: 'プレイヤーの勝利', enemy: '敵の勝利', draw: '引き分け' } as const;

// 倍率表示の「×1」は観戦用に調整した基準再生速度。
const NORMAL_PLAYBACK_RATE = 0.65;

/** 行動履歴に並べる出来事：武将の指示の変更 */
type HistoryEvent = Extract<BattleEvent, { kind: 'order' }>;

function historyEvents(result: { events: BattleEvent[] }): HistoryEvent[] {
  return result.events.filter((event): event is HistoryEvent => event.kind === 'order');
}

function createBattleHistory(setup: BattleSetup, events: HistoryEvent[], dt: number) {
  const unitNames = new Map<string, string>([
    ...setup.player.units.map((unit, index) => [`P:${unit.id}`, unitLabel(unit, index)] as const),
    ...setup.enemy.units.map((unit, index) => [`E:${unit.id}`, `敵 ${unitLabel(unit, index)}`] as const),
  ]);

  function intentLabel(intent: OrderIntent): string {
    switch (intent.kind) {
      // 向く敵（face）があれば、どの敵の方を向いて待つかも出す（向く敵が変わるたびに履歴に残るので、行を見分けられるように。#135）
      case 'hold': return intent.face === undefined ? 'その場で待つ' : `${unitNames.get(intent.face) ?? '敵部隊'}の方を向いて、その場で待つ`;
      case 'goal': return '敵の本陣へ向かう';
      case 'attack': return `${unitNames.get(intent.target) ?? '敵部隊'}へ向かう`;
      case 'move': return `地点（${intent.point.x.toFixed(1)}, ${intent.point.y.toFixed(1)}）へ向かう`;
    }
  }

  function historyLabel(event: HistoryEvent): string {
    const aim = aimLabel(event.aim);
    return `${aim ? `狙い：${aim}・` : ''}指示：${intentLabel(event.intent)}・索敵時は「${REACTION_LABEL[event.reaction]}」`;
  }

  const section = document.createElement('section');
  section.setAttribute('aria-labelledby', 'battle-history-title');
  section.innerHTML = `
    <h2 id="battle-history-title">部隊の行動履歴</h2>
    <div class="history-filters">
      <label>軍・部隊 <select id="history-unit">
        <option value="">すべての部隊</option>
        <option value="P:">味方のみ</option>
        <option value="E:">敵のみ</option>
        ${([['P:', '味方', setup.player], ['E:', '敵', setup.enemy]] as const).map(([prefix, label, army]) => `
          <optgroup label="${label}">${army.units.map((unit, index) => `
            <option value="${esc(prefix + unit.id)}">${esc(unitLabel(unit, index))}</option>`).join('')}</optgroup>`).join('')}
      </select></label>
    </div>
    <p id="history-empty" class="small"></p>
    <ol id="history-events" class="history-events" aria-label="行動履歴"></ol>`;
  const unitFilter = section.querySelector<HTMLSelectElement>('#history-unit')!;
  const list = section.querySelector<HTMLOListElement>('#history-events')!;
  const empty = section.querySelector<HTMLElement>('#history-empty')!;
  const callbacks: { seek?: (step: number, unit: string) => void; filter?: (unit: string | undefined) => void } = {};
  const stepAt = (time: number) => Math.round(time / dt);
  const selectedUnit = () => unitNames.has(unitFilter.value) ? unitFilter.value : undefined;
  let ordered: HistoryEvent[];
  let filtered: HistoryEvent[];
  let through = 0;
  let shown = 0;

  function renderThrough(step: number): void {
    through = Math.max(through, step);
    while (shown < filtered.length && stepAt(filtered[shown].time) <= through) {
      const event = filtered[shown++];
      const prefix = event.unit.startsWith('P:') ? '味方 ' : '';
      list.insertAdjacentHTML('beforeend', `<li><button type="button" data-history-step="${stepAt(event.time)}" data-history-unit="${esc(event.unit)}">
        <span class="history-time">${event.time.toFixed(2)} 秒</span>
        <span><strong>${esc(prefix + (unitNames.get(event.unit) ?? event.unit))}</strong><span class="history-detail">${esc(historyLabel(event))}</span></span>
      </button></li>`);
    }
    empty.hidden = shown > 0;
  }

  function applyFilters(): void {
    const unit = unitFilter.value;
    const actor = selectedUnit();
    filtered = ordered.filter((event) => !unit || (actor ? event.unit === actor : event.unit.startsWith(unit)));
    shown = 0;
    list.replaceChildren();
    empty.textContent = unit ? '条件に合う行動はありません。' : '行動はまだ記録されていません。';
    renderThrough(through);
  }

  function reset(next: HistoryEvent[]): void {
    ordered = [...next].sort((a, b) => stepAt(a.time) - stepAt(b.time));
    through = 0;
    applyFilters();
  }

  unitFilter.addEventListener('change', () => {
    applyFilters();
    callbacks.filter?.(selectedUnit());
  });
  list.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-history-step]');
    if (button) callbacks.seek?.(Number(button.dataset.historyStep), button.dataset.historyUnit!);
  });

  reset(events);
  return { section, callbacks, unitNames, selectedUnit, renderThrough, reset };
}

function createReplay() {
  const cfg = configFor(plan);
  const setup = armiesFor(plan);
  const result = runBattle(setup, cfg, COMMANDERS);
  const history = createBattleHistory(setup, historyEvents(result), cfg.dt);
  return { cfg, setup, result, history };
}

function showBattle(replay = createReplay(), selection?: { step: number; unit: string }): void {
  const { cfg, setup, history } = replay;
  const battleMarks = new Map<string, string | undefined>([
    ...setup.player.units.map((unit) => [`P:${unit.id}`, commanderMark(unit)] as const),
    ...setup.enemy.units.map((unit) => [`E:${unit.id}`, commanderMark(unit)] as const),
  ]);
  const sightRanges = new Map<string, number>([
    ...setup.player.units.map((unit) => [`P:${unit.id}`, sightRangeOf(unit, cfg)] as const),
    ...setup.enemy.units.map((unit) => [`E:${unit.id}`, sightRangeOf(unit, cfg)] as const),
  ]);
  const view = new View(cfg);
  let result = replay.result;
  let fingerprint = JSON.stringify(result);
  let rerunNote = '';
  let playT = (selection?.step ?? 0) * cfg.dt;
  let playing = selection === undefined;
  let inspectedUnit = selection?.unit ?? history.selectedUnit();
  let speed = 1;
  let lastTs: number | null = null;
  let raf = 0;

  app.innerHTML = `
    <h1>自動配置戦略ゲーム（試作）— 戦闘</h1>
    ${RULES_LINK}
    <div class="layout">
      <div class="game-board" style="width:${view.size}px">
        ${fieldLineControls(true)}
        <canvas id="field"></canvas>
        <p class="hint">${fieldLegend(cfg)}　橙の波紋＝狼煙、！＝危機を感知</p>
      </div>
      <div class="panel">
        <section>
          <p>部隊数：味方 ${setup.player.units.length}・敵 ${setup.enemy.units.length}／ダメージ方式：${cfg.damageMode === 'all' ? '接敵中の全員へ' : '1 部隊だけへ'}</p>
          <p class="clock" id="clock"></p>
          <table class="score" id="score"></table>
        </section>
        <section>
          <div class="row">
            <button id="play" class="primary"></button>
            速度 <select id="speed">
              ${[0.5, 1, 2, 4, 8].map((s) => `<option value="${s}" ${s === 1 ? 'selected' : ''}>×${s}</option>`).join('')}
            </select>
            <button id="restart">最初から</button>
          </div>
          <input type="range" id="seek" min="0" step="1" style="width:100%">
        </section>
        <section id="result" class="result"></section>
        <div id="battle-history-slot"></div>
        <section>
          <button id="rerun">同じ設定で再実行</button>
          <button id="back">設定に戻る</button>
          <p class="small" id="rerun-note"></p>
        </section>
      </div>
    </div>`;
  const canvas = document.getElementById('field') as HTMLCanvasElement;
  const ctx = setupCanvas(canvas, view);
  const clock = document.getElementById('clock')!;
  const score = document.getElementById('score')!;
  const playBtn = document.getElementById('play') as HTMLButtonElement;
  const seek = document.getElementById('seek') as HTMLInputElement;
  const resultBox = document.getElementById('result')!;
  document.getElementById('battle-history-slot')!.replaceWith(history.section);
  history.callbacks.filter = (unit) => {
    inspectedUnit = unit;
    render();
  };
  history.callbacks.seek = (step, unit) => {
    playT = step * cfg.dt;
    playing = false;
    inspectedUnit = unit;
    render();
  };
  bindFieldLineControls(render);

  const lastIndex = () => result.frames.length - 1;
  const frameAt = (t: number): Frame => result.frames[Math.min(lastIndex(), Math.max(0, Math.floor(t / cfg.dt + 1e-9)))];

  function render(): void {
    const f = frameAt(playT);
    drawField(ctx, view, ['player', 'enemy']);
    if (fieldLines.ripple) {
      for (const ripple of f.ripples) drawBattleRipple(ctx, view, ripple);
    }
    for (const u of f.units) drawUnitRanges(ctx, view, u, fieldLines, u.engaged);
    if (fieldLines.sight) {
      const inspected = f.units.find((u) => u.id === inspectedUnit);
      if (inspected) drawSightRange(ctx, view, inspected, sightRanges.get(inspected.id) ?? 0);
    }
    for (const u of f.units) {
      if (u.alerted && !u.engaged) drawBattleAlert(ctx, view, u);
    }
    for (const u of f.units) {
      drawUnit(ctx, view, u, u.heading, u.side, u.type, u.strength, {
        selected: u.id === inspectedUnit,
        commanderMark: battleMarks.get(u.id),
      });
    }

    clock.textContent = `経過 ${f.time.toFixed(2)} 秒 ／ 制限 ${cfg.timeLimit} 秒`;
    const sum = (s: Side) => f.units.filter((u) => u.side === s).reduce((a, u) => a + u.strength, 0);
    const cnt = (s: Side) => f.units.filter((u) => u.side === s).length;
    score.innerHTML = `
      <tr><th></th><th>残兵</th><th>部隊</th></tr>
      <tr class="p"><td>プレイヤー</td><td>${Math.ceil(sum('player')).toLocaleString()}</td><td>${cnt('player')}</td></tr>
      <tr class="e"><td>敵</td><td>${Math.ceil(sum('enemy')).toLocaleString()}</td><td>${cnt('enemy')}</td></tr>`;
    seek.max = String(lastIndex());
    const step = Math.round(f.time / cfg.dt);
    seek.value = String(step);
    history.renderThrough(step);
    playBtn.textContent = playing ? '一時停止' : '再生';

    const atEnd = f === result.frames[lastIndex()];
    resultBox.style.display = atEnd ? '' : 'none';
    if (atEnd) {
      resultBox.className = `result ${result.winner}`;
      resultBox.innerHTML = `
        <h2>${WINNER_LABEL[result.winner]}</h2>
        <p>終了理由：${REASON_LABEL[result.reason]}</p>
        <p>経過時間：${result.time.toFixed(2)} 秒</p>
        <p>残兵：プレイヤー ${Math.ceil(result.remaining.player).toLocaleString()} 人（${result.survivors.player} 部隊）／
           敵 ${Math.ceil(result.remaining.enemy).toLocaleString()} 人（${result.survivors.enemy} 部隊）</p>`;
    }
    document.getElementById('rerun-note')!.textContent = rerunNote;
  }

  function tick(ts: number): void {
    if (!app.hidden && lastTs !== null && playing) {
      playT += ((ts - lastTs) / 1000) * NORMAL_PLAYBACK_RATE * speed;
      if (playT >= result.time) {
        playT = result.time;
        playing = false;
      }
    }
    lastTs = ts;
    if (!app.hidden) render();
    raf = requestAnimationFrame(tick);
  }

  playBtn.addEventListener('click', () => {
    if (!playing && playT >= result.time) playT = 0;
    playing = !playing;
  });
  document.getElementById('speed')!.addEventListener('change', (e) => (speed = Number((e.target as HTMLSelectElement).value)));
  document.getElementById('restart')!.addEventListener('click', () => {
    playT = 0;
    playing = true;
  });
  seek.addEventListener('input', () => {
    playT = Number(seek.value) * cfg.dt;
    playing = false;
  });
  document.getElementById('rerun')!.addEventListener('click', () => {
    result = replay.result = runBattle(setup, cfg, COMMANDERS);
    const fp = JSON.stringify(result);
    rerunNote = fp === fingerprint ? '再実行の結果は前回と完全に一致しました。' : '注意：前回と結果が異なります。';
    fingerprint = fp;
    playT = 0;
    playing = true;
    history.reset(historyEvents(result));
    render();
  });
  document.getElementById('back')!.addEventListener('click', () => {
    cancelAnimationFrame(raf);
    showSetup(replay);
  });
  render();
  if (selection) {
    canvas.scrollIntoView({ block: 'nearest' });
    playBtn.focus({ preventScroll: true });
  }
  raf = requestAnimationFrame(tick);
}

showSetup();

let stopRules: (() => void) | undefined;
function showLocation(): void {
  const rulesOpen = location.hash === '#/rules';
  app.hidden = rulesOpen;
  rulesPage.hidden = !rulesOpen;
  if (rulesOpen) {
    stopRules ??= showRules(rulesPage, configFor(plan), NORMAL_PLAYBACK_RATE);
    rulesPage.querySelector('h1')?.focus();
  } else if (stopRules) {
    stopRules();
    stopRules = undefined;
    rulesPage.replaceChildren();
    app.querySelector<HTMLElement>('.game-rules-link')?.focus();
  }
}

window.addEventListener('hashchange', showLocation);
showLocation();
