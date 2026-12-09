import './style.css';
import { EPS } from '../core/config';
import { add, dist, initialHeading, sub } from '../core/geometry';
import { runBattle, type BattleEvent, type MarchEvent } from '../core/simulation';
import type { OrderIntent } from '../core/commander';
import type { BattleSetup, Frame, MarchStart, MarchWait, MarchWaypoint, Reaction, Side, UnitSetup, UnitType, Vec } from '../core/types';
import { deployRange, validateArmyForMatch } from '../core/validate';
import { COMMANDERS } from '../data/commanders';
import { getPreset, PRESETS } from '../data/presets';
import { drawArrow, drawBattleAlert, drawBattleRipple, drawUnitRanges, drawField, drawUnit, MARCH_ROUTE_COLOR, ORDER_COLORS, fieldLegend, setupCanvas, TYPE_NAME, unitBodyContains, VIEW, View } from './render';
import { showRules } from './rules';
import {
  configFor, defaultPlan, enemyArmyFor, FIELD_LINE_KEYS, loadFieldLines, loadPlan, saveFieldLines, savePlan, setEnemyCommander,
  type FieldLineVisibility, type PlayerPlan,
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
  sight: '索敵範囲',
  movement: '味方の進入制限',
  combat: '戦闘範囲・交戦中',
  route: '味方の進軍矢印',
  enemyRoute: '敵の進軍矢印',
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

const REACTION_LABEL: Record<Reaction, string> = { advance: '進む', hold: '止まる', retreat: '引く' };
const INSPECTED_ENEMY_ROUTE_COLOR = '#942b53';
const unitLabel = (unit: UnitSetup, index: number) => `${index + 1} ${TYPE_NAME[unit.type]}`;
const waypointLabel = (point: MarchWaypoint, index: number) => point.name?.trim() || `頂点 ${index + 1}`;

function segmentLabel(unit: UnitSetup, index: number): string | undefined {
  const to = unit.path[index + 1];
  if (!to) return undefined;
  const from = index < 0 ? '初期位置' : waypointLabel(unit.path[index], index);
  return `${from} → ${waypointLabel(to, index + 1)}`;
}

function segmentOptionLabel(unit: UnitSetup, index: number): string {
  return segmentLabel(unit, index - 1) ?? `終点・${waypointLabel(unit.path[index - 1], index - 1)}`;
}
/** 部隊に割り当てた武将。いなければ経路で指示する */
const commanderOf = (unit: UnitSetup) => (unit.commanderId === undefined ? undefined : COMMANDERS[unit.commanderId]);
/** 戦闘で使われる経路。武将の付いた部隊は経路を武将が決めるので、設定してある経路は使われない */
const plannedPath = (unit: UnitSetup) => (commanderOf(unit) ? [] : unit.path);
/** 盤面の駒に付ける武将の印（武将名の頭文字） */
const commanderMark = (unit: UnitSetup) => commanderOf(unit)?.name.charAt(0);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function orderColor(unitId: string): string {
  const idx = plan.army.units.findIndex((u) => u.id === unitId);
  return ORDER_COLORS[idx % ORDER_COLORS.length];
}

// ============================================================
// 設定画面
// ============================================================
function showSetup(replay?: ReturnType<typeof createReplay>): void {
  const cfg = configFor(plan);
  const view = new View(cfg);
  const selected = new Set(plan.army.units.slice(0, 1).map((unit) => unit.id));
  const setupTabs = { orders: '部隊指示', enemy: '敵部隊', plan: '作戦一覧', match: '対戦設定' };
  type SetupTab = keyof typeof setupTabs;
  const tabKeys = Object.keys(setupTabs) as SetupTab[];
  let activeTab: SetupTab = 'orders';
  let selectedEnemyId: string | undefined;
  type RouteHit = { unit: UnitSetup; index: number; point: Vec };
  type RoutePick = RouteHit & { gap: number; onUnit?: boolean };
  let mode: { kind: 'select' } | { kind: 'draw'; unitId: string; placing: boolean } = { kind: 'select' };
  let drag:
    | null
    | { kind: 'move'; last: Vec; route?: RouteHit }
    | { kind: 'box'; from: Vec; to: Vec; enemy?: UnitSetup }
    | { kind: 'board'; from: Vec; moved: boolean }
    | { kind: 'segment'; hit: RoutePick; from: Vec; point?: Vec }
    | { kind: 'waypoint'; index: number; from: Vec; point: Vec; moved: boolean }
    | { kind: 'draw'; anchor: Vec; end?: Vec } = null;
  let lastVertexTap: { unit: UnitSetup; index: number; time: number; pointerType: string } | undefined;
  let deletedRoute: { unit: UnitSetup; path: MarchWaypoint[]; start?: MarchStart } | undefined;
  let activeVertex: number | undefined;
  let vertexSelected = false;
  let insertion: RouteHit | undefined;
  let pickingArrival = false;
  let arrivalPointerId: number | undefined;
  let arrivalOptions: { unit: UnitSetup; index: number }[] = [];
  const setupListeners = new AbortController();
  let errors: string[] = [];
  let notices: string[] = [];

  app.innerHTML = `
    <h1>自動配置戦略ゲーム（試作）— 設定</h1>
    ${RULES_LINK}
    <div class="layout setup-layout" id="route-editor">
      <div class="game-board" style="width:${view.size}px">
        ${fieldLineControls()}
        <canvas id="field"></canvas>
        <p class="hint" id="hint"></p>
        <p class="hint">${fieldLegend(cfg)}　色の点と矢印は味方の経路、ピンクの矢印は敵の経路</p>
      </div>
      <div class="panel" id="panel">
        <section class="unit-panel">
          <h2>部隊ごとの指示</h2>
          <div class="setup-tabs" role="tablist" aria-label="対戦準備">
            ${tabKeys.map((key) => `<button type="button" role="tab" id="tab-${key}" data-setup-tab="${key}"
              aria-controls="setup-${key}">${setupTabs[key]}</button>`).join('')}
          </div>
          <div id="setup-orders" role="tabpanel" aria-labelledby="tab-orders">
            <div id="unit-controls"></div>
            <div id="route-controls" class="route-controls" role="group" aria-label="進軍経路"></div>
          </div>
          <div id="setup-enemy" role="tabpanel" aria-labelledby="tab-enemy" hidden></div>
          <div id="setup-plan" role="tabpanel" aria-labelledby="tab-plan" hidden>
            <div id="march-plan-items" class="march-plan"></div>
          </div>
          <div id="setup-match" class="match-settings" role="tabpanel" aria-labelledby="tab-match" hidden>
            <label>敵プリセット
              <select id="preset">${PRESETS.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
            </label>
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
          <div class="setup-actions">
            <button type="button" id="start" class="primary">戦闘開始</button>
            <button type="button" id="reset">初期状態に戻す</button>
          </div>
          <div id="setup-errors"></div>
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
  const unitControls = document.getElementById('unit-controls')!;
  const enemyControls = document.getElementById('setup-enemy')!;
  const routeEditor = document.getElementById('route-editor')!;
  const routeControls = document.getElementById('route-controls')!;
  const hint = document.getElementById('hint')!;
  const planItems = document.getElementById('march-plan-items')!;
  bindFieldLineControls(draw);

  const enemyPreset = () => getPreset(plan.presetId);
  const enemyUnits = () => enemyArmyFor(plan).units;
  const enemySelection = (units: UnitSetup[]) => units.find((unit) => unit.id === selectedEnemyId) ?? units[0];
  const hitUnit = (p: Vec, units: UnitSetup[]) =>
    [...units].reverse().find((unit) => dist(unit.pos, p) <= cfg.unitDiameter / 2);
  const unitAt = (p: Vec) => hitUnit(p, plan.army.units);
  const enemyAt = (p: Vec) => hitUnit(p, enemyUnits());

  const editingUnit = () => {
    if (mode.kind !== 'draw') return undefined;
    const { unitId } = mode;
    return plan.army.units.find((u) => u.id === unitId);
  };

  const routeUnit = () => selected.size === 1 ? plan.army.units.find((u) => selected.has(u.id)) : undefined;

  function selectUnit(unit: UnitSetup): void {
    drag = null;
    selected.clear();
    selected.add(unit.id);
    activeTab = 'orders';
    exitRouteEditor();
  }

  function selectEnemy(unit: UnitSetup): void {
    drag = null;
    selectedEnemyId = unit.id;
    activeTab = 'enemy';
    exitRouteEditor();
  }

  function editRoute(unit: UnitSetup, placing = false): void {
    selectUnit(unit);
    mode = { kind: 'draw', unitId: unit.id, placing };
  }

  function exitRouteEditor(): void {
    mode = { kind: 'select' };
    activeVertex = undefined;
    vertexSelected = false;
    insertion = undefined;
    lastVertexTap = undefined;
    pickingArrival = false;
    arrivalPointerId = undefined;
    arrivalOptions = [];
  }

  function updateRoute(unit: UnitSetup, path: MarchWaypoint[]): void {
    unit.path = path;
    if (deletedRoute?.unit === unit) deletedRoute = undefined;
  }

  function canInsertVertex({ unit, index, point }: RouteHit): boolean {
    const start = unit.path[index - 1] ?? unit.pos;
    return dist(start, point) > EPS && dist(unit.path[index], point) > EPS;
  }

  function selectSegment(hit: RouteHit): void {
    const { unit, index } = hit;
    editRoute(unit);
    activeVertex = index > 0 ? index - 1 : undefined;
    if (canInsertVertex(hit)) insertion = hit;
  }

  function insertVertex(hit: RouteHit): void {
    if (!canInsertVertex(hit)) return;
    const { unit, index, point } = hit;
    const path = [...unit.path];
    path.splice(index, 0, point);
    updateRoute(unit, path);
    insertion = undefined;
    activeVertex = index;
    vertexSelected = true;
  }

  function deleteRoute(unit: UnitSetup, index?: number): void {
    deletedRoute = { unit, path: unit.path };
    insertion = undefined;
    lastVertexTap = undefined;
    unit.path = index === undefined ? [] : unit.path.filter((_, i) => i !== index);
    activeVertex = undefined;
    vertexSelected = false;
    if (!unit.path.length) {
      deletedRoute.start = unit.marchStart;
      delete unit.marchStart;
      selectUnit(unit);
    }
  }

  function timingControls(unit: UnitSetup): string {
    if (mode.kind !== 'draw' || mode.placing || !unit.path.length) return '';
    if (pickingArrival) {
      return `<div class="route-timing">
        ${arrivalOptions.length ? '重なった地点から合図を選択' : '合図にする味方の丸印を盤面で選択'}
        ${arrivalOptions.map(({ unit: ally, index }, choice) => `<button type="button" data-arrival-choice="${choice}">
          ${unitLabel(ally, plan.army.units.indexOf(ally))}・${esc(waypointLabel(ally.path[index], index))}</button>`).join('')}
        <label for="arrival-target-picker">地点一覧</label>
        <select id="arrival-target-picker">
          <option value="" selected disabled>味方の地点を選ぶ</option>
          ${plan.army.units.map((ally, unitIndex) => ally === unit || !ally.path.length || commanderOf(ally) ? '' : `
            <optgroup label="${unitLabel(ally, unitIndex)}">
              ${ally.path.map((point, index) => `<option value="${unitIndex}:${index}">${esc(waypointLabel(point, index))}</option>`).join('')}
            </optgroup>`).join('')}
        </select>
        <button type="button" data-route-action="cancel-pick">取り消す</button>
      </div>`;
    }
    const point = activeVertex === undefined ? undefined : unit.path[activeVertex];
    const name = point && vertexSelected ? `<label class="route-timing">地点名 <input type="text" id="waypoint-name" maxlength="20"
      placeholder="頂点 ${(activeVertex ?? 0) + 1}" value="${esc(point.name ?? '')}"></label>` : '';
    const segment = segmentLabel(unit, activeVertex ?? -1);
    if (!segment) return name;
    const start = getCondition(unit);
    const signal = start?.kind === 'contact' || start?.kind === 'arrival' ? start : undefined;
    const value = signal?.kind === 'contact' ? `contact:${signal.allyId}` : start?.kind ?? (point ? 'none' : 'time');
    const hasTargets = plan.army.units.some((ally) => ally !== unit && ally.path.length > 0 && !commanderOf(ally));
    const options = [
      ...(point ? [['none', '合図なし']] : []),
      ['time', '開戦からの時間'],
      ...plan.army.units.flatMap((ally, index) => ally === unit ? [] : [[`contact:${ally.id}`, `${unitLabel(ally, index)}の接敵`]]),
      ['arrival', hasTargets || value === 'arrival' ? '味方の頂点到着' : '味方の頂点到着（経路が必要）'],
    ];
    const seconds = (key: string, label: string, n: number) => `<input type="number" data-route-seconds="${key}"
      aria-label="${label}" min="0" step="0.1" value="${esc(String(n))}">`;
    const follow = point ? '次の区間' : '出発';
    const departure = point ? waypointLabel(point, activeVertex ?? -1) : '初期位置';
    return `${name}<div class="route-timing">
      <div class="route-segment">対象区間 <strong data-route-segment>${esc(segment)}</strong></div>
      <div>出発地点 <strong data-route-departure>${esc(departure)}</strong></div>
      <label>${follow}の合図 <select id="march-trigger">
        ${options.map(([key, label]) => `<option value="${esc(key)}" ${key === value ? 'selected' : ''}
          ${key === 'arrival' && !hasTargets && key !== value ? 'disabled' : ''}>${label}</option>`).join('')}
      </select></label>
      ${value === 'time' ? `<label>開戦から ${seconds('departure', point ? '再出発までの秒数' : '出発までの秒数',
        start?.kind === 'time' ? start.seconds : 0)} 秒後</label>` : ''}
      ${point ? `<label>到着後 ${seconds('waypoint', '頂点での待機秒数', point.wait ?? 0)} 秒待つ</label>` : ''}
      ${signal?.kind === 'arrival' ? `<span>${esc(describeCondition(signal))}</span>
        <button type="button" data-route-action="pick">地点を選び直す</button>` : ''}
      ${signal ? `<label>合図が来なければ <select id="march-fallback">
        <option value="" ${signal.fallback === undefined ? 'selected' : ''}>待ち続ける</option>
        <option value="time" ${signal.fallback !== undefined ? 'selected' : ''}>開戦からの時刻で進む</option>
      </select></label>
      ${signal.fallback !== undefined ? `<label>開戦から ${seconds('fallback', '代わりに進むまでの秒数', signal.fallback)} 秒後</label>` : ''}` : ''}
    </div>`;
  }

  function getCondition(unit: UnitSetup): MarchStart | undefined {
    return activeVertex === undefined ? unit.marchStart : unit.path[activeVertex]?.next;
  }

  function setCondition(unit: UnitSetup, condition: MarchStart | undefined): void {
    if (activeVertex === undefined) unit.marchStart = condition;
    else patchVertex(unit, { next: condition });
  }

  function patchVertex(unit: UnitSetup, patch: Partial<MarchWaypoint>): void {
    if (activeVertex === undefined) return;
    const path = [...unit.path];
    path[activeVertex] = { ...path[activeVertex], ...patch };
    updateRoute(unit, path);
  }

  function describeCondition(condition: MarchStart, units = plan.army.units): string {
    if (condition.kind === 'time') return `開戦から ${condition.seconds} 秒`;
    const index = units.findIndex((ally) => ally.id === condition.allyId);
    const ally = units[index];
    const name = ally ? unitLabel(ally, index) : '指定した味方';
    if (condition.kind === 'contact') return `${name}が接敵`;
    const at = ally?.path.findIndex((point) => point.id === condition.waypointId) ?? -1;
    return `${name}が${at < 0 ? '削除された地点' : `「${waypointLabel(ally.path[at], at)}」`}に到着`;
  }

  function marchDetails(units: UnitSetup[], condition?: MarchStart, wait = 0): string[] {
    const parts = [];
    if (condition && (condition.kind !== 'time' || condition.seconds > 0)) {
      parts.push(describeCondition(condition, units));
      if (condition.kind !== 'time' && condition.fallback !== undefined) parts.push(`合図なしなら開戦 ${condition.fallback} 秒後`);
    }
    if (wait > 0) parts.push(`到着後 ${wait} 秒待つ`);
    return parts;
  }

  function renderMarchPlan(): void {
    const rows: string[] = [];
    for (const [index, unit] of plan.army.units.entries()) {
      const commander = commanderOf(unit);
      if (commander) {
        rows.push(`<li>${unitLabel(unit, index)}・武将「${esc(commander.name)}」が指示する</li>`);
        continue;
      }
      const addRow = (idx: number, condition?: MarchStart, wait = 0) => {
        const segment = segmentLabel(unit, idx);
        if (!segment) return;
        const parts = marchDetails(plan.army.units, condition, wait);
        if (parts.length) rows.push(`<li><button type="button" data-plan-unit="${index}" data-plan-point="${idx}">
          ${unitLabel(unit, index)}・${esc(segment)}</button> ${esc(parts.join(' ／ '))}</li>`);
      };
      addRow(-1, unit.marchStart);
      unit.path.slice(0, -1).forEach((point, idx) => addRow(idx, point.next, point.wait));
    }
    planItems.innerHTML = rows.length ? `<ul>${rows.join('')}</ul>` : '<p class="small">矢印や頂点に設定した進軍条件と、武将を割り当てた部隊がここに表示されます。</p>';
  }

  planItems.addEventListener('click', (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-plan-unit]');
    if (!button) return;
    const unit = plan.army.units[Number(button.dataset.planUnit)];
    editRoute(unit);
    const index = Number(button.dataset.planPoint);
    activeVertex = index >= 0 ? index : undefined;
    renderPanel();
    draw();
    routeControls.scrollIntoView({ block: 'nearest' });
    routeControls.querySelector<HTMLElement>('select, input')?.focus({ preventScroll: true });
  });

  function renderRouteControls(): void {
    const unit = routeUnit();
    if (!unit) {
      routeControls.textContent = '部隊を1つ選ぶと進軍経路を編集できます。';
      return;
    }
    const commander = commanderOf(unit);
    if (commander) {
      routeControls.innerHTML = `<p class="small commander-note">武将「${esc(commander.name)}」が戦闘中に行き先と索敵時の反応を決めます。
        経路で指示するには、武将を「なし」にします。</p>`;
      return;
    }
    const editing = mode.kind === 'draw';
    const placing = mode.kind === 'draw' && mode.placing;
    const hasRoute = unit.path.length > 0;
    const title = `${unitLabel(unit, plan.army.units.indexOf(unit))}の進軍経路`;
    const section = editing && !placing ? String((activeVertex ?? -1) + 1) : '';
    routeControls.innerHTML = `
      <strong><span class="swatch" style="background:${orderColor(unit.id)}"></span> ${title}</strong>
      ${hasRoute && !pickingArrival ? `<div class="route-timing"><label for="route-segment-picker">区間</label>
        <select id="route-segment-picker">
          <option value="" disabled ${section === '' ? 'selected' : ''}>区間を選ぶ</option>
          ${unit.path.map((_, index) => `<option value="${index}" ${section === String(index) ? 'selected' : ''}>
            ${esc(segmentOptionLabel(unit, index))}</option>`).join('')}
          <option value="${unit.path.length}" ${section === String(unit.path.length) ? 'selected' : ''}>
            ${esc(segmentOptionLabel(unit, unit.path.length))}</option>
        </select></div>` : ''}
      <div class="route-actions" ${pickingArrival ? 'hidden' : ''}>
        ${editing
          ? `${hasRoute && !placing ? '<button type="button" class="primary" data-route-action="add">＋ 終点から延ばす</button>' : ''}
             ${insertion ? '<button type="button" data-route-action="insert-vertex">＋ この区間に頂点を追加</button>' : ''}
             ${!vertexSelected && !placing && activeVertex !== undefined ? '<button type="button" data-route-action="edit-start">出発地点を編集</button>' : ''}
             ${vertexSelected && !placing ? '<button type="button" data-route-action="delete-vertex" class="route-delete">頂点を削除</button>' : ''}`
          : `<button type="button" class="primary" data-route-action="edit">${hasRoute ? '経路を編集' : '経路を描く'}</button>`}
        ${hasRoute ? '<button type="button" data-route-action="delete" class="route-delete">経路を削除</button>' : ''}
        ${deletedRoute?.unit === unit ? '<button type="button" data-route-action="undo">削除を戻す</button>' : ''}
      </div>${timingControls(unit)}`;
  }

  routeControls.addEventListener('click', (ev) => {
    const choice = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-arrival-choice]')?.dataset.arrivalChoice;
    if (pickingArrival && choice !== undefined) {
      const option = arrivalOptions[Number(choice)];
      if (option) chooseArrival(option);
      return;
    }
    const action = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-route-action]')?.dataset.routeAction;
    const unit = routeUnit();
    if (!unit || !action) return;
    if (action === 'insert-vertex' && insertion && !pickingArrival) {
      insertVertex(insertion);
      commit();
      routeControls.querySelector<HTMLElement>('#waypoint-name')?.focus({ preventScroll: true });
      return;
    }
    if (action === 'edit-start' && activeVertex !== undefined) {
      vertexSelected = true;
      insertion = undefined;
      renderRouteControls();
      draw();
      routeControls.querySelector<HTMLElement>('#waypoint-name')?.focus();
      return;
    }
    if (action === 'pick' || action === 'cancel-pick') {
      pickingArrival = action === 'pick';
      arrivalPointerId = undefined;
      arrivalOptions = [];
      renderRouteControls();
      draw();
      routeControls.querySelector<HTMLElement>(pickingArrival ? '#arrival-target-picker' : '#march-trigger')?.focus({ preventScroll: true });
      return;
    }
    if (action === 'edit' || action === 'add') {
      editRoute(unit, action === 'add' || unit.path.length === 0);
    } else if (action === 'delete' || (action === 'delete-vertex' && vertexSelected && activeVertex !== undefined)) {
      deleteRoute(unit, action === 'delete' ? undefined : activeVertex);
    } else if (action === 'undo' && deletedRoute?.unit === unit) {
      unit.path = deletedRoute.path;
      if (deletedRoute.start) unit.marchStart = deletedRoute.start;
      deletedRoute = undefined;
      editRoute(unit);
    }
    commit();
    routeControls.querySelector('button')?.focus({ preventScroll: true });
  });
  routeControls.addEventListener('input', (ev) => {
    const input = ev.target;
    const unit = editingUnit();
    if (!(input instanceof HTMLInputElement) || !unit) return;
    if (input.id === 'waypoint-name') {
      patchVertex(unit, { name: input.value });
      const picker = routeControls.querySelector<HTMLSelectElement>('#route-segment-picker');
      for (const option of picker?.options ?? []) {
        if (option.value !== '') option.textContent = segmentOptionLabel(unit, Number(option.value));
      }
      const segment = routeControls.querySelector('[data-route-segment]');
      if (segment) segment.textContent = segmentLabel(unit, activeVertex ?? -1) ?? '';
      const departure = routeControls.querySelector('[data-route-departure]');
      if (departure && activeVertex !== undefined) departure.textContent = waypointLabel(unit.path[activeVertex], activeVertex);
      savePlan(plan);
      renderMarchPlan();
      draw();
      return;
    }
    if (!input.dataset.routeSeconds) return;
    const seconds = input.valueAsNumber;
    if (!Number.isFinite(seconds) || seconds < 0) return;
    if (input.dataset.routeSeconds === 'departure') {
      setCondition(unit, { kind: 'time', seconds });
    } else if (input.dataset.routeSeconds === 'waypoint') {
      patchVertex(unit, { wait: seconds });
    } else {
      const condition = getCondition(unit);
      if (condition && condition.kind !== 'time') setCondition(unit, { ...condition, fallback: seconds });
    }
    savePlan(plan);
    renderMarchPlan();
  });
  routeControls.addEventListener('change', (ev) => {
    const control = ev.target;
    if (control instanceof HTMLSelectElement && control.id === 'arrival-target-picker' && pickingArrival && control.value) {
      const [unitIndex, index] = control.value.split(':').map(Number);
      const ally = plan.army.units[unitIndex];
      if (ally?.path[index]) chooseArrival({ unit: ally, index });
      routeControls.querySelector<HTMLSelectElement>('#march-trigger')?.focus({ preventScroll: true });
      return;
    }
    if (control instanceof HTMLSelectElement && control.id === 'route-segment-picker') {
      const unit = routeUnit();
      if (!unit || control.value === '') return;
      const index = Number(control.value);
      const end = unit.path[index];
      if (end) {
        const start = unit.path[index - 1] ?? unit.pos;
        selectSegment({ unit, index, point: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } });
      } else {
        editRoute(unit);
        activeVertex = unit.path.length - 1;
        vertexSelected = true;
      }
      renderRouteControls();
      draw();
      routeControls.querySelector<HTMLSelectElement>('#route-segment-picker')?.focus({ preventScroll: true });
      return;
    }
    const unit = editingUnit();
    if (!unit) return;
    const condition = getCondition(unit);
    if (control instanceof HTMLInputElement && control.dataset.routeSeconds
      && (!Number.isFinite(control.valueAsNumber) || control.valueAsNumber < 0)) {
      const point = activeVertex === undefined ? undefined : unit.path[activeVertex];
      const previous = control.dataset.routeSeconds === 'waypoint' ? point?.wait
        : condition?.kind === 'time' ? condition.seconds : condition?.fallback;
      control.value = String(previous ?? 0);
    }
    if (!(control instanceof HTMLSelectElement)) return;
    if (control.id === 'march-trigger') {
      if (control.value === 'arrival') pickingArrival = true;
      else if (control.value === 'none') setCondition(unit, undefined);
      else if (control.value === 'time') setCondition(unit, { kind: 'time', seconds: 0 });
      else setCondition(unit, {
        kind: 'contact', allyId: control.value.slice('contact:'.length),
        fallback: condition?.kind !== 'time' ? condition?.fallback : undefined,
      });
    } else if (control.id === 'march-fallback' && condition && condition.kind !== 'time') {
      setCondition(unit, { ...condition, fallback: control.value ? 10 : undefined });
    } else return;
    commit();
    routeControls.querySelector<HTMLSelectElement>(pickingArrival ? '#arrival-target-picker' : `#${control.id}`)?.focus({ preventScroll: true });
  });

  const commit = () => {
    savePlan(plan);
    errors = [];
    renderPanel();
    draw();
  };

  function closeRouteEditor(): void {
    if (mode.kind !== 'draw' || drag) return;
    exitRouteEditor();
    renderRouteControls();
    draw();
  }

  routeEditor.addEventListener('pointerleave', (ev) => {
    if (ev.pointerType !== 'touch' && !pickingArrival) closeRouteEditor();
  });
  document.addEventListener('pointerdown', (ev) => {
    if (ev.target !== canvas) lastVertexTap = undefined;
    if (ev.target instanceof Node && !routeEditor.contains(ev.target)) closeRouteEditor();
  }, { signal: setupListeners.signal });
  window.addEventListener('resize', draw, { signal: setupListeners.signal });

  function draw(): void {
    drawField(ctx, view, ['player', 'enemy']);
    const enemies = enemyUnits();
    const inspectedEnemy = activeTab === 'enemy' ? enemySelection(enemies) : undefined;
    const editing = editingUnit();
    const waypoint = drag?.kind === 'waypoint' ? drag : undefined;
    const segment = drag?.kind === 'segment' ? drag : undefined;
    const editingPath = editing && [...editing.path];
    if (editingPath && waypoint) {
      editingPath[waypoint.index] = { ...editingPath[waypoint.index], ...waypoint.point };
    }
    if (editingPath && segment?.point) editingPath.splice(segment.hit.index, 0, segment.point);
    const pathFor = (u: UnitSetup) => u === editing && editingPath ? editingPath : u.path;
    const draft = drag?.kind === 'draw' ? drag : undefined;
    for (const u of enemies) drawUnitRanges(ctx, view, u.pos, fieldLines);
    for (const u of plan.army.units) drawUnitRanges(ctx, view, u.pos, fieldLines);
    if (fieldLines.enemyRoute) {
      for (const u of enemies) {
        if (u !== inspectedEnemy) drawArrow(ctx, view, u.pos, plannedPath(u), MARCH_ROUTE_COLOR.enemy, 1.45);
      }
      if (inspectedEnemy) drawArrow(ctx, view, inspectedEnemy.pos, plannedPath(inspectedEnemy), INSPECTED_ENEMY_ROUTE_COLOR, 1.45);
    }
    for (const u of plan.army.units) {
      if (commanderOf(u)) continue;
      if (fieldLines.route || u === editing || pickingArrival) drawArrow(ctx, view, u.pos, pathFor(u), orderColor(u.id));
    }
    if (fieldLines.enemyRoute && inspectedEnemy) {
      ctx.save();
      ctx.strokeStyle = INSPECTED_ENEMY_ROUTE_COLOR;
      ctx.lineWidth = 2;
      ctx.font = 'bold 11px sans-serif';
      for (const [index, point] of plannedPath(inspectedEnemy).entries()) {
        const { x, y } = view.toScreen(point);
        const name = waypointLabel(point, index);
        const onRight = x + 8 + ctx.measureText(name).width <= view.size;
        ctx.textAlign = onRight ? 'left' : 'right';
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = INSPECTED_ENEMY_ROUTE_COLOR;
        ctx.fillText(name, x + (onRight ? 8 : -8), Math.max(12, y - 5));
      }
      ctx.restore();
    }
    if (editing && editingPath && mode.kind === 'draw' && !mode.placing && !pickingArrival && !segment?.point) {
      const index = activeVertex ?? -1;
      const to = editingPath[index + 1];
      if (to) {
        const a = view.toScreen(editingPath[index] ?? editing.pos);
        const b = view.toScreen(to);
        ctx.save();
        ctx.strokeStyle = '#303844';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.restore();
      }
    }
    if (draft?.end) drawArrow(ctx, view, draft.anchor, [draft.end], '#333333');
    const pending = insertion && !pickingArrival && !drag ? insertion : undefined;
    if (pending) {
      const point = view.toScreen(pending.point);
      ctx.save();
      ctx.strokeStyle = '#184e9c';
      ctx.fillStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(point.x, point.y - 5);
      ctx.lineTo(point.x + 5, point.y);
      ctx.lineTo(point.x, point.y + 5);
      ctx.lineTo(point.x - 5, point.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    for (const u of enemies) {
      drawUnit(ctx, view, u.pos, initialHeading(u.pos, plannedPath(u), 'enemy'), 'enemy', u.type, cfg.unitStrength, {
        selected: u === inspectedEnemy,
        commanderMark: commanderMark(u),
      });
    }
    for (const u of plan.army.units) {
      const commanded = commanderOf(u) !== undefined;
      const path = commanded ? plannedPath(u) : u.path.length === 0 && u === editing && draft?.end ? [draft.end] : pathFor(u);
      drawUnit(ctx, view, u.pos, initialHeading(u.pos, path, 'player'), 'player', u.type, cfg.unitStrength, {
        selected: activeTab !== 'enemy' && selected.has(u.id),
        orderColor: !commanded && fieldLines.route && u.path.length > 0 ? orderColor(u.id) : undefined,
        commanderMark: commanderMark(u),
      });
    }
    if (editing && editingPath) {
      ctx.save();
      ctx.strokeStyle = orderColor(editing.id);
      ctx.lineWidth = 2;
      ctx.font = 'bold 11px sans-serif';
      for (const [index, point] of editingPath.entries()) {
        const endpoint = index === editingPath.length - 1;
        if (endpoint && draft?.end) continue;
        const p = view.toScreen(point);
        const isSelected = segment?.point ? index === segment.hit.index : vertexSelected && index === activeVertex;
        ctx.fillStyle = isSelected ? orderColor(editing.id) : '#fff';
        ctx.beginPath();
        ctx.arc(p.x, p.y, endpoint ? 4 : 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (point.name?.trim()) {
          ctx.fillStyle = '#222';
          ctx.fillText(point.name, p.x + 10, p.y - 5);
        }
      }
      ctx.restore();
    }
    const linked = editing && getCondition(editing);
    if (linked?.kind === 'arrival' && !pickingArrival) {
      const ally = plan.army.units.find((unit) => unit.id === linked.allyId);
      const index = ally?.path.findIndex((point) => point.id === linked.waypointId) ?? -1;
      if (ally && !commanderOf(ally) && index >= 0) {
        const { x, y } = view.toScreen(ally.path[index]);
        ctx.save();
        ctx.strokeStyle = orderColor(ally.id);
        ctx.fillStyle = '#222';
        ctx.lineWidth = 2;
        ctx.font = 'bold 11px sans-serif';
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillText(waypointLabel(ally.path[index], index), x + 12, y - 6);
        ctx.restore();
      }
    }
    if (pickingArrival) {
      ctx.save();
      ctx.font = 'bold 11px sans-serif';
      ctx.lineWidth = 2;
      for (const ally of plan.army.units) {
        if (ally === editing) continue;
        for (const [index, point] of ally.path.entries()) {
          const { x, y } = view.toScreen(point);
          ctx.strokeStyle = orderColor(ally.id);
          ctx.fillStyle = '#fff';
          ctx.beginPath();
          ctx.arc(x, y, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#222';
          ctx.fillText(waypointLabel(point, index), x + 10, y - 5);
        }
      }
      ctx.restore();
    }
    if (drag?.kind === 'box') {
      const a = view.toScreen(drag.from);
      const b = view.toScreen(drag.to);
      ctx.strokeStyle = '#333';
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
      ctx.setLineDash([]);
    }
    const placing = mode.kind === 'draw' && mode.placing;
    hint.textContent = pickingArrival
      ? '合図にしたい味方の丸印をタップします。'
      : placing
      ? '線の行き先をタップするか、ドラッグして指定します。'
      : editing
        ? '線をタップすると区間を選択、ドラッグすると頂点を追加。丸印はドラッグで移動、ダブルクリック・ダブルタップで削除。'
        : '味方はドラッグで配置を移動。敵部隊やピンクの矢印をタップすると進軍経路を確認できます。';
  }

  /** 選択中の部隊をまとめて delta だけ動かす（配置範囲内に収め、重なるなら動かさない） */
  function tryMoveSelected(delta: Vec): void {
    const { yMin, yMax } = deployRange('player', cfg);
    const sel = plan.army.units.filter((u) => selected.has(u.id));
    let dx = delta.x;
    let dy = delta.y;
    for (const u of sel) {
      dx = Math.min(Math.max(dx, -u.pos.x), cfg.fieldSize - u.pos.x);
      dy = Math.min(Math.max(dy, yMin - u.pos.y), yMax - u.pos.y);
    }
    const moved = sel.map((u) => ({ x: u.pos.x + dx, y: u.pos.y + dy }));
    const others = plan.army.units.filter((u) => !selected.has(u.id));
    for (const p of moved)
      for (const o of others)
        if (Math.hypot(p.x - o.pos.x, p.y - o.pos.y) < cfg.unitDiameter - EPS) return;
    sel.forEach((u, i) => (u.pos = moved[i]));
  }

  const fieldPoint = (ev: PointerEvent): Vec => {
    const r = canvas.getBoundingClientRect();
    return view.toField({ x: (ev.clientX - r.left) * view.size / r.width, y: (ev.clientY - r.top) * view.size / r.height });
  };
  const fieldDistance = (pixels: number) => pixels * view.size / (canvas.getBoundingClientRect().width * VIEW.scale);
  const clampField = (p: Vec): Vec => ({
    x: Math.min(Math.max(p.x, 0), cfg.fieldSize),
    y: Math.min(Math.max(p.y, 0), cfg.fieldSize),
  });
  const routeDestination = (anchor: Vec, p: Vec): Vec | undefined => {
    const end = clampField(p);
    return dist(anchor, end) > 0.05 ? end : undefined;
  };

  function routeSegmentAt(unit: UnitSetup, p: Vec, limit: number) {
    let nearest: { index: number; point: Vec; gap: number } | undefined;
    let from = unit.pos;
    for (const [index, end] of unit.path.entries()) {
      const delta = sub(end, from);
      const offset = sub(p, from);
      const lengthSquared = delta.x ** 2 + delta.y ** 2;
      if (lengthSquared > EPS ** 2) {
        const fraction = Math.min(1, Math.max(0, (offset.x * delta.x + offset.y * delta.y) / lengthSquared));
        const point = { x: from.x + delta.x * fraction, y: from.y + delta.y * fraction };
        const gap = dist(p, point);
        if (gap < limit) {
          nearest = { index, point, gap };
          limit = gap;
        }
      }
      from = end;
    }
    return nearest;
  }

  function routeAt(units: UnitSetup[], p: Vec, distance = fieldDistance(12)): RoutePick | undefined {
    let nearest: RoutePick | undefined;
    // 等距離なら、盤面で上に描かれた経路を選ぶ。
    for (const unit of [...units].reverse()) {
      const segment = routeSegmentAt(unit, p, distance);
      if (!segment) continue;
      nearest = { unit, ...segment };
      distance = segment.gap;
    }
    return nearest;
  }

  function routeForGesture(p: Vec, unit: UnitSetup | undefined, enemy: UnitSetup | undefined, editing: UnitSetup | undefined): RoutePick | undefined {
    if (enemy && unitBodyContains(cfg, enemy.pos, initialHeading(enemy.pos, plannedPath(enemy), 'enemy'), p)) return undefined;
    const onUnit = unit !== undefined && unitBodyContains(cfg, unit.pos, initialHeading(unit.pos, plannedPath(unit), 'player'), p);
    const segment = editing && routeSegmentAt(editing, p, fieldDistance(12));
    if (editing && segment) {
      const hit = { unit: editing, ...segment, onUnit };
      if (!onUnit || (editing === unit && canInsertVertex(hit))) return hit;
    }
    if (onUnit) return undefined;
    return fieldLines.route ? routeAt(plan.army.units.filter((ally) => !commanderOf(ally)), p) : undefined;
  }

  const enemyRouteUnitAt = (p: Vec, distance?: number) =>
    fieldLines.enemyRoute ? routeAt(enemyUnits().filter((enemy) => !commanderOf(enemy)), p, distance)?.unit : undefined;

  function* waypointHits(unit: UnitSetup, p: Vec) {
    const { path } = unit;
    const hitRadius = fieldDistance(14);
    for (let index = path.length - 1; index >= 0; index--) {
      const point = path[index];
      const gap = dist(p, point);
      const before = dist(point, path[index - 1] ?? unit.pos);
      const after = path[index + 1] ? dist(point, path[index + 1]) : Infinity;
      // 短い区間でも、隣の丸印との間に線をタップできる領域を残す。
      const radius = Math.min(hitRadius, before > EPS ? before * 0.4 : Infinity, after > EPS ? after * 0.4 : Infinity);
      if (gap < radius) yield { index, gap };
    }
  }

  function waypointAt(unit: UnitSetup, p: Vec): number | undefined {
    let nearest: number | undefined;
    let distance = Infinity;
    const endpoint = unit.path.length - 1;
    for (const { index, gap } of waypointHits(unit, p)) {
      // 終点と重なった中間点をつかんで離せるようにする。
      if (gap < distance || (gap === distance && nearest === endpoint)) {
        nearest = index;
        distance = gap;
      }
    }
    return nearest;
  }

  function pickArrival(p: Vec): void {
    const editing = editingUnit();
    if (!editing) return;
    const radius = fieldDistance(14);
    arrivalOptions = plan.army.units.flatMap((unit) => {
      if (unit === editing || commanderOf(unit)) return [];
      return unit.path.flatMap((point, index) => dist(point, p) < radius ? [{ unit, index }] : []);
    });
    if (arrivalOptions.length === 1) chooseArrival(arrivalOptions[0]);
    else renderRouteControls();
  }

  function chooseArrival(option: { unit: UnitSetup; index: number }): void {
    const editing = editingUnit();
    if (!editing) return;
    const point = option.unit.path[option.index];
    point.id ??= Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36)).join('-');
    const current = getCondition(editing);
    setCondition(editing, {
      kind: 'arrival', allyId: option.unit.id, waypointId: point.id,
      fallback: current?.kind !== 'time' ? current?.fallback : undefined,
    });
    pickingArrival = false;
    arrivalOptions = [];
    commit();
  }

  canvas.addEventListener('pointerdown', (ev) => {
    if (!ev.isPrimary || ev.button !== 0) return;
    canvas.setPointerCapture(ev.pointerId);
    if (pickingArrival) {
      lastVertexTap = undefined;
      arrivalPointerId = ev.pointerId;
      return;
    }
    const p = fieldPoint(ev);
    const editing = editingUnit();
    if (editing && mode.kind === 'draw' && mode.placing) {
      lastVertexTap = undefined;
      drag = { kind: 'draw', anchor: editing.path.at(-1) ?? editing.pos };
      draw();
      return;
    }
    const waypoint = editing && waypointAt(editing, p);
    if (editing && waypoint !== undefined) {
      const point = editing.path[waypoint];
      drag = { kind: 'waypoint', index: waypoint, from: p, point, moved: false };
      activeVertex = waypoint;
      vertexSelected = true;
      insertion = undefined;
      draw();
      return;
    }
    lastVertexTap = undefined;
    const u = unitAt(p);
    const enemy = !editing && (u || ev.shiftKey) ? undefined : enemyAt(p);
    const route = !editing && ev.shiftKey ? undefined : routeForGesture(p, u, enemy, editing);
    const enemyOnRoute = !u && !enemy && !ev.shiftKey ? enemyRouteUnitAt(p, route?.gap) : undefined;
    if (route && !enemyOnRoute && (editing || !u)) {
      selectSegment(route);
      drag = { kind: 'segment', hit: route, from: p };
    } else if (editing) {
      drag = { kind: 'board', from: p, moved: false };
    } else if (u) {
      activeTab = 'orders';
      if (ev.shiftKey) {
        if (selected.has(u.id)) selected.delete(u.id);
        else selected.add(u.id);
      } else if (!selected.has(u.id)) {
        selected.clear();
        selected.add(u.id);
      }
      drag = selected.has(u.id) ? { kind: 'move', last: p, route } : null;
    } else {
      if (!ev.shiftKey && !enemy) selected.clear();
      drag = { kind: 'box', from: p, to: p, enemy: enemy ?? enemyOnRoute };
    }
    renderPanel();
    draw();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!ev.isPrimary || !drag) return;
    const p = fieldPoint(ev);
    if (drag.kind === 'move') {
      if (drag.route && dist(drag.last, p) <= fieldDistance(8)) return;
      drag.route = undefined;
      tryMoveSelected({ x: p.x - drag.last.x, y: p.y - drag.last.y });
      drag.last = p;
    } else if (drag.kind === 'box') {
      drag.to = p;
      if (dist(drag.from, p) > fieldDistance(8)) {
        if (drag.enemy) selected.clear();
        drag.enemy = undefined;
      }
    } else if (drag.kind === 'waypoint') {
      const editing = editingUnit();
      drag.moved ||= dist(drag.from, p) > fieldDistance(5);
      if (editing && drag.moved) drag.point = clampField(add(editing.path[drag.index], sub(p, drag.from)));
    } else if (drag.kind === 'segment') {
      if (drag.point || dist(drag.from, p) > fieldDistance(5)) {
        drag.point = clampField(add(drag.hit.point, sub(p, drag.from)));
      }
    } else if (drag.kind === 'board') {
      drag.moved ||= dist(drag.from, p) > fieldDistance(5);
    } else {
      drag.end = routeDestination(drag.anchor, p);
    }
    draw();
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (!ev.isPrimary) return;
    const p = fieldPoint(ev);
    if (pickingArrival) {
      if (ev.button === 0 && arrivalPointerId === ev.pointerId) {
        arrivalPointerId = undefined;
        pickArrival(p);
      }
      return;
    }
    if (!drag) return;
    if (drag.kind === 'move' && drag.route && dist(drag.last, p) <= fieldDistance(8)) {
      selectSegment(drag.route);
    } else if (drag.kind === 'box' && drag.enemy && dist(drag.from, p) <= fieldDistance(8)) {
      selectEnemy(drag.enemy);
    } else if (drag.kind === 'box') {
      const x0 = Math.min(drag.from.x, drag.to.x), x1 = Math.max(drag.from.x, drag.to.x);
      const y0 = Math.min(drag.from.y, drag.to.y), y1 = Math.max(drag.from.y, drag.to.y);
      for (const u of plan.army.units)
        if (u.pos.x >= x0 && u.pos.x <= x1 && u.pos.y >= y0 && u.pos.y <= y1) selected.add(u.id);
      if (selected.size) activeTab = 'orders';
    } else if (drag.kind === 'draw' && mode.kind === 'draw' && mode.placing) {
      const end = routeDestination(drag.anchor, p);
      const editing = editingUnit();
      if (end && editing) {
        updateRoute(editing, [...editing.path, end]);
        mode.placing = false;
      }
    } else if (drag.kind === 'board' && !drag.moved && dist(drag.from, p) <= fieldDistance(5)) {
      const unit = unitAt(p);
      const enemy = enemyAt(p) ?? enemyRouteUnitAt(p);
      if (unit) selectUnit(unit);
      else if (enemy) selectEnemy(enemy);
      else exitRouteEditor();
    } else if (drag.kind === 'segment') {
      if (drag.point || dist(drag.from, p) > fieldDistance(5)) {
        const point = clampField(add(drag.hit.point, sub(p, drag.from)));
        insertVertex({ ...drag.hit, point });
      } else if (drag.hit.onUnit) {
        selectUnit(drag.hit.unit);
      }
    } else if (drag.kind === 'waypoint') {
      const editing = editingUnit();
      if (editing) {
        const index = drag.index;
        if (drag.moved || dist(drag.from, p) > fieldDistance(5)) {
          lastVertexTap = undefined;
          const path = [...editing.path];
          const point = clampField(add(path[index], sub(p, drag.from)));
          if (dist(point, path[index]) > EPS) {
            path[index] = { ...path[index], ...point };
            updateRoute(editing, path);
          }
        } else if (lastVertexTap?.unit === editing && lastVertexTap.index === index
          && lastVertexTap.pointerType === ev.pointerType && ev.timeStamp - lastVertexTap.time <= 500) {
          deleteRoute(editing, index);
        } else {
          lastVertexTap = { unit: editing, index, time: ev.timeStamp, pointerType: ev.pointerType };
        }
      }
    }
    const bounds = routeEditor.getBoundingClientRect();
    if (ev.clientX < bounds.left || ev.clientX > bounds.right || ev.clientY < bounds.top || ev.clientY > bounds.bottom) {
      exitRouteEditor();
    }
    drag = null;
    commit();
  });
  canvas.addEventListener('pointercancel', (ev) => {
    if (arrivalPointerId === ev.pointerId) arrivalPointerId = undefined;
    if (!ev.isPrimary || !drag) return;
    lastVertexTap = undefined;
    drag = null;
    commit();
  });
  canvas.addEventListener('lostpointercapture', (ev) => {
    if (arrivalPointerId === ev.pointerId) arrivalPointerId = undefined;
  });

  function unitGrid(units: UnitSetup[], side: Side, isSelected: (unit: UnitSetup) => boolean): string {
    return `<div class="unit-grid" data-side="${side}" role="group" aria-label="${side === 'enemy' ? '敵部隊を選択' : '部隊を選択'}">
      ${units.map((unit, index) => `<button type="button" data-select-unit="${index}" aria-pressed="${isSelected(unit)}">
        <span class="swatch" style="background:${side === 'enemy' ? MARCH_ROUTE_COLOR.enemy : orderColor(unit.id)}"></span>
        ${unitLabel(unit, index)}</button>`).join('')}
    </div>`;
  }

  function renderEnemyControls(): void {
    const preset = enemyPreset();
    const units = enemyUnits();
    const unit = enemySelection(units);
    const commander = unit && commanderOf(unit);
    // 選択欄の値は、プリセットの武将に代えて付けた武将。代えていなければ ''（プリセットどおり）
    const assigned = plan.enemyCommanders?.[plan.presetId] ?? {};
    const choiceOf = (enemy: UnitSetup) => assigned[enemy.id] ?? '';
    const shared = units.every((enemy) => choiceOf(enemy) === choiceOf(units[0])) ? choiceOf(units[0]) : undefined;
    const presetCommanderName = (enemy: UnitSetup | undefined) => {
      const id = enemy && preset.army.units.find((original) => original.id === enemy.id)?.commanderId;
      return id === undefined ? undefined : COMMANDERS[id]?.name;
    };
    const commanderOptions = (current: string | undefined, presetName?: string) => `
      <option value="" ${current === '' ? 'selected' : ''}>プリセットどおり${presetName ? `（${esc(presetName)}）` : ''}</option>
      ${Object.values(COMMANDERS).map((option) => `<option value="${esc(option.id)}"
        ${current === option.id ? 'selected' : ''}>${esc(option.name)}</option>`).join('')}`;
    const route = unit?.path.map((_, index) => {
      const start = unit.path[index - 1];
      const details = marchDetails(units, index === 0 ? unit.marchStart : start?.next, start?.wait);
      const timing = details.join(' ／ ') || (index === 0 ? '開戦後すぐ進む' : '到着したら進む');
      return `<li><strong>${esc(segmentOptionLabel(unit, index))}</strong><span>${esc(timing)}</span></li>`;
    }).join('');
    enemyControls.innerHTML = `
      <p class="enemy-preset">敵プリセット <strong>${esc(preset.name)}</strong></p>
      <div class="enemy-commander-all"><label for="enemy-commander-all">全部隊の武将</label>
        <select id="enemy-commander-all">${commanderOptions(shared ?? '')}</select>
        <button type="button" id="apply-enemy-commander-all">全部隊に付ける</button>
        ${shared === undefined ? '<span class="small">（今は部隊ごとに異なる）</span>' : ''}</div>
      ${unitGrid(units, 'enemy', (enemy) => enemy === unit)}
      ${unit ? `<div class="unit-properties">
        <div><label for="enemy-commander">武将</label> <select id="enemy-commander">${commanderOptions(choiceOf(unit), presetCommanderName(unit))}</select></div>
      </div>
      <dl class="enemy-facts">
        <div><dt>兵種</dt><dd>${TYPE_NAME[unit.type]}</dd></div>
        ${commander ? '' : `<div><dt>索敵時の反応</dt><dd>${REACTION_LABEL[unit.reaction]}</dd></div>
        <div><dt>進軍経路</dt><dd>${unit.path.length ? `${unit.path.length} 区間` : 'なし'}</dd></div>`}
      </dl>
      ${commander ? `<p class="small commander-description">${esc(commander.description)}</p>` : ''}` : ''}
      ${route && !commander ? `<ul class="enemy-route" aria-label="敵の進軍経路">${route}</ul>` : ''}`;
  }

  /**
   * 武将を付けた部隊の到着は進軍の合図にできないので、それを合図にしていたほかの部隊の合図を外す。
   * 合図が来ないときの時刻を決めてあればその時刻で進み、なければ合図なしにする。外した部隊の一覧を返す。
   */
  function releaseArrivalSignals(commanded: UnitSetup): string[] {
    const released: string[] = [];
    const release = (condition: MarchStart | undefined): MarchStart | undefined | false => {
      if (condition?.kind !== 'arrival' || condition.allyId !== commanded.id) return false;
      return condition.fallback === undefined ? undefined : { kind: 'time', seconds: condition.fallback };
    };
    for (const [index, ally] of plan.army.units.entries()) {
      let changed = false;
      const start = release(ally.marchStart);
      if (start !== false) {
        changed = true;
        if (start) ally.marchStart = start;
        else delete ally.marchStart;
      }
      ally.path = ally.path.map((point) => {
        const next = release(point.next);
        if (next === false) return point;
        changed = true;
        const { next: _, ...rest } = point;
        return next ? { ...rest, next } : rest;
      });
      if (changed) released.push(unitLabel(ally, index));
    }
    if (!released.length) return [];
    const name = unitLabel(commanded, plan.army.units.indexOf(commanded));
    return [`${name}に武将を付けたので、${name}の到着を待つ合図を外しました（${released.join('・')}）。合図が来ないときの時刻を決めていた区間は、その時刻に進みます。`];
  }

  function renderPanel(): void {
    for (const key of tabKeys) {
      const active = activeTab === key;
      const tab = panel.querySelector<HTMLButtonElement>(`#tab-${key}`)!;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panel.querySelector<HTMLElement>(`#setup-${key}`)!.hidden = !active;
    }
    const unit = routeUnit();
    unitControls.innerHTML = `
      ${unitGrid(plan.army.units, 'player', (friendly) => selected.has(friendly.id))}
      ${unit ? `<div class="unit-properties">
        <div><label for="unit-type">兵種</label> <select id="unit-type">
          ${(Object.keys(TYPE_NAME) as UnitType[]).map((type) => `<option value="${type}"
            ${unit.type === type ? 'selected' : ''}>${TYPE_NAME[type]}</option>`).join('')}
        </select></div>
        <div><label for="unit-commander">武将</label> <select id="unit-commander">
          <option value="" ${commanderOf(unit) ? '' : 'selected'}>なし（経路で指示）</option>
          ${Object.values(COMMANDERS).map((commander) => `<option value="${esc(commander.id)}"
            ${unit.commanderId === commander.id ? 'selected' : ''}>${esc(commander.name)}</option>`).join('')}
        </select></div>
        ${commanderOf(unit) ? '' : `<div><label for="unit-reaction">索敵時の反応</label> <select id="unit-reaction">
          ${(Object.keys(REACTION_LABEL) as Reaction[]).map((reaction) => `<option value="${reaction}"
            ${unit.reaction === reaction ? 'selected' : ''}>${REACTION_LABEL[reaction]}</option>`).join('')}
        </select></div>`}
        ${commanderOf(unit) ? `<p class="small commander-description">${esc(commanderOf(unit)!.description)}</p>` : ''}
      </div>` : ''}`;
    renderRouteControls();
    renderEnemyControls();
    renderMarchPlan();
    panel.querySelector('#setup-errors')!.innerHTML = (errors.length
      ? `<ul class="errors">${errors.map((error) => `<li>${esc(error)}</li>`).join('')}</ul>`
      : '') + (notices.length
      ? `<ul class="notices" role="status">${notices.map((notice) => `<li>${esc(notice)}</li>`).join('')}</ul>`
      : '');
  }

  function switchTab(tab: SetupTab): void {
    activeTab = tab;
    if (tab !== 'orders') {
      drag = null;
      exitRouteEditor();
    }
    renderPanel();
    draw();
    panel.querySelector<HTMLButtonElement>(`#tab-${tab}`)?.focus({ preventScroll: true });
  }

  const tablist = panel.querySelector('[role="tablist"]')!;
  tablist.addEventListener('click', (ev) => {
    const tab = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-setup-tab]');
    if (tab) switchTab(tab.dataset.setupTab as SetupTab);
  });
  tablist.addEventListener('keydown', (event) => {
    const ev = event as KeyboardEvent;
    const index = tabKeys.indexOf(activeTab);
    let next: number;
    switch (ev.key) {
      case 'ArrowLeft': next = (index + tabKeys.length - 1) % tabKeys.length; break;
      case 'ArrowRight': next = (index + 1) % tabKeys.length; break;
      case 'Home': next = 0; break;
      case 'End': next = tabKeys.length - 1; break;
      default: return;
    }
    ev.preventDefault();
    switchTab(tabKeys[next]);
  });

  unitControls.addEventListener('click', (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-select-unit]');
    if (!button) return;
    selectUnit(plan.army.units[Number(button.dataset.selectUnit)]);
    renderPanel();
    draw();
    unitControls.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
  });
  unitControls.addEventListener('change', (ev) => {
    const control = ev.target;
    const unit = routeUnit();
    if (!(control instanceof HTMLSelectElement) || !unit) return;
    if (control.id === 'unit-type') unit.type = control.value as UnitType;
    else if (control.id === 'unit-reaction') unit.reaction = control.value as Reaction;
    else if (control.id === 'unit-commander') {
      if (control.value) {
        unit.commanderId = control.value;
        notices = releaseArrivalSignals(unit);
      } else {
        delete unit.commanderId;
        notices = [];
      }
      exitRouteEditor();
    } else return;
    commit();
    unitControls.querySelector<HTMLSelectElement>(`#${control.id}`)?.focus({ preventScroll: true });
  });
  const commanderIdOf = (select: HTMLSelectElement) => (select.value === '' ? undefined : select.value);
  enemyControls.addEventListener('change', (ev) => {
    const control = ev.target as HTMLSelectElement;
    if (control.id !== 'enemy-commander') return;
    const unit = enemySelection(enemyUnits());
    if (!unit) return;
    setEnemyCommander(plan, [unit.id], commanderIdOf(control));
    commit();
    enemyControls.querySelector<HTMLSelectElement>('#enemy-commander')?.focus({ preventScroll: true });
  });
  enemyControls.addEventListener('click', (ev) => {
    // 全部隊への割り当ては、選択欄を動かしただけでは変えず、ボタンを押したときに変える
    // （矢印キーで選択欄を動かすと、その場で change が起き、部隊ごとの割り当てが消えてしまうため）
    if ((ev.target as HTMLElement).closest('#apply-enemy-commander-all')) {
      const choice = enemyControls.querySelector<HTMLSelectElement>('#enemy-commander-all')!;
      setEnemyCommander(plan, enemyUnits().map((unit) => unit.id), commanderIdOf(choice));
      commit();
      enemyControls.querySelector<HTMLButtonElement>('#apply-enemy-commander-all')?.focus({ preventScroll: true });
    }
  });
  enemyControls.addEventListener('click', (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-select-unit]');
    if (!button) return;
    selectEnemy(enemyUnits()[Number(button.dataset.selectUnit)]);
    renderPanel();
    draw();
    enemyControls.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
  });

  const preset = panel.querySelector<HTMLSelectElement>('#preset')!;
  const damage = panel.querySelector<HTMLSelectElement>('#dmg')!;
  const rippleRadius = panel.querySelector<HTMLInputElement>('#ripple-radius')!;
  const rippleValue = panel.querySelector<HTMLOutputElement>('#ripple-radius-value')!;
  function renderMatchSettings(): void {
    preset.value = plan.presetId;
    damage.value = plan.damageMode;
    rippleRadius.value = String(configFor(plan).battleRippleRadius);
    rippleValue.value = `${rippleRadius.value} マス`;
  }
  preset.addEventListener('change', () => {
    plan.presetId = preset.value;
    selectedEnemyId = undefined;
    commit();
  });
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
    errors = validateArmyForMatch(plan.army, 'player', configFor(plan), COMMANDERS);
    if (errors.length) {
      renderPanel();
      return;
    }
    savePlan(plan);
    setupListeners.abort();
    showBattle();
  });
  panel.querySelector('#reset')!.addEventListener('click', () => {
    if (!confirm('部隊の配置と指示、対戦設定を初期状態に戻しますか？')) return;
    plan = defaultPlan();
    selectedEnemyId = undefined;
    selectUnit(plan.army.units[0]);
    deletedRoute = undefined;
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

/** 行動履歴に並べる出来事：経路の進み具合と、武将の指示の変更 */
type OrderEvent = Extract<BattleEvent, { kind: 'order' }>;
type HistoryEvent = MarchEvent | OrderEvent;

const HISTORY_ACTIONS: Record<HistoryEvent['kind'], string> = {
  arrive: '到着',
  depart: '出発・再出発',
  wait: '待機開始',
  interrupt: '経路の中断',
  order: '武将の指示',
};

function historyEvents(result: { marchEvents: MarchEvent[]; events: BattleEvent[] }): HistoryEvent[] {
  return [...result.marchEvents, ...result.events.filter((event): event is OrderEvent => event.kind === 'order')];
}

function createBattleHistory(setup: BattleSetup, events: HistoryEvent[], dt: number) {
  const unitNames = new Map<string, string>([
    ...setup.player.units.map((unit, index) => [`P:${unit.id}`, unitLabel(unit, index)] as const),
    ...setup.enemy.units.map((unit, index) => [`E:${unit.id}`, `敵 ${unitLabel(unit, index)}`] as const),
  ]);
  const battlePlaces = new Map<string, Map<string, string>>();
  const battleUnits = new Map<string, UnitSetup>();
  for (const [prefix, army] of [['P:', setup.player], ['E:', setup.enemy]] as const) {
    for (const unit of army.units) {
      const names = new Map<string, string>();
      unit.path.forEach((point, index) => {
        if (point.id) names.set(point.id, waypointLabel(point, index));
      });
      battlePlaces.set(prefix + unit.id, names);
      battleUnits.set(prefix + unit.id, unit);
    }
  }
  function waitLabel(wait: MarchWait): string {
    if ('remaining' in wait) {
      return `${wait.kind === 'departure' ? '出発' : '再出発'}まであと ${wait.remaining.toFixed(2)} 秒`;
    }
    const ally = unitNames.get(wait.allyId) ?? '指定した味方';
    const place = wait.kind === 'arrival' ? battlePlaces.get(wait.allyId)?.get(wait.waypointId) : undefined;
    const reason = wait.kind === 'contact' ? `${ally}の接敵を待機中`
      : `${ally}の「${place ?? '削除された地点'}」到着を待機中`;
    return wait.fallbackRemaining === undefined ? reason : `${reason}（合図なしならあと ${wait.fallbackRemaining.toFixed(2)} 秒）`;
  }

  function intentLabel(intent: OrderIntent): string {
    switch (intent.kind) {
      case 'hold': return 'その場で待つ';
      case 'goal': return '敵の本陣へ向かう';
      case 'attack': return `${unitNames.get(intent.target) ?? '敵部隊'}へ向かう`;
      case 'move': return `地点（${intent.point.x.toFixed(1)}, ${intent.point.y.toFixed(1)}）へ向かう`;
    }
  }

  function historyLabel(event: HistoryEvent): string {
    if (event.kind === 'order') {
      const unit = battleUnits.get(event.unit);
      const commander = unit && commanderOf(unit);
      return `武将「${commander?.name ?? '不明'}」の指示：${intentLabel(event.intent)}・索敵時は「${REACTION_LABEL[event.reaction]}」`;
    }
    if (event.kind === 'interrupt') {
      const target = unitNames.get(event.target) ?? '敵部隊';
      return `${event.source === 'ripple' ? '狼煙で検知' : '索敵で発見'}（${target}）・経路を中断して「${REACTION_LABEL[event.reaction]}」`;
    }
    const index = event.kind === 'wait' ? event.waypointIndex - 1 : event.waypointIndex;
    const unit = battleUnits.get(event.unit);
    const point = unit?.path[index];
    const place = point ? waypointLabel(point, index) : '初期位置';
    if (event.kind === 'wait') {
      const plannedPosition = point ?? unit?.pos;
      const location = plannedPosition && dist(event.position, plannedPosition) <= EPS ? `「${place}」` : '現在地';
      const reason = event.fixed && event.wait.kind === 'waypoint'
        ? `到着後の待機・残り ${event.wait.remaining.toFixed(2)} 秒` : waitLabel(event.wait);
      return `${location}で待機開始・${reason}`;
    }
    return event.kind === 'arrive' ? `「${place}」に到着` : `「${place}」へ出発`;
  }

  const section = document.createElement('section');
  section.setAttribute('aria-labelledby', 'march-history-title');
  section.innerHTML = `
    <h2 id="march-history-title">部隊の行動履歴</h2>
    <div class="history-filters">
      <label>軍・部隊 <select id="history-unit">
        <option value="">すべての部隊</option>
        <option value="P:">味方のみ</option>
        <option value="E:">敵のみ</option>
        ${([['P:', '味方', setup.player], ['E:', '敵', setup.enemy]] as const).map(([prefix, label, army]) => `
          <optgroup label="${label}">${army.units.map((unit, index) => `
            <option value="${esc(prefix + unit.id)}">${esc(unitLabel(unit, index))}</option>`).join('')}</optgroup>`).join('')}
      </select></label>
      <label>行動 <select id="history-action">
        <option value="">すべての行動</option>
        ${Object.entries(HISTORY_ACTIONS).map(([action, label]) => `<option value="${action}">${label}</option>`).join('')}
      </select></label>
    </div>
    <p id="history-empty" class="small"></p>
    <ol id="history-events" class="history-events" aria-label="行動履歴"></ol>`;
  const unitFilter = section.querySelector<HTMLSelectElement>('#history-unit')!;
  const actionFilter = section.querySelector<HTMLSelectElement>('#history-action')!;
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
    const action = actionFilter.value;
    const actor = selectedUnit();
    filtered = ordered.filter((event) => (!action || event.kind === action)
      && (!unit || (actor ? event.unit === actor : event.unit.startsWith(unit))));
    shown = 0;
    list.replaceChildren();
    empty.textContent = unit || action ? '条件に合う行動はありません。' : '行動はまだ記録されていません。';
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
  actionFilter.addEventListener('change', applyFilters);
  list.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-history-step]');
    if (button) callbacks.seek?.(Number(button.dataset.historyStep), button.dataset.historyUnit!);
  });

  reset(events);
  return { section, callbacks, unitNames, waitLabel, selectedUnit, renderThrough, reset };
}

function createReplay() {
  const cfg = configFor(plan);
  const enemy = getPreset(plan.presetId);
  const setup = { player: structuredClone(plan.army), enemy: enemyArmyFor(plan) };
  const result = runBattle(setup, cfg, COMMANDERS);
  const history = createBattleHistory(setup, historyEvents(result), cfg.dt);
  return { cfg, setup, enemyName: enemy.name, result, history };
}

function showBattle(replay = createReplay(), selection?: { step: number; unit: string }): void {
  const { cfg, setup, history } = replay;
  const battleMarks = new Map<string, string | undefined>([
    ...setup.player.units.map((unit) => [`P:${unit.id}`, commanderMark(unit)] as const),
    ...setup.enemy.units.map((unit) => [`E:${unit.id}`, commanderMark(unit)] as const),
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
        <p class="hint">予定経路の矢印は<span style="color:${MARCH_ROUTE_COLOR.player}">青が味方</span>、<span style="color:${MARCH_ROUTE_COLOR.enemy}">ピンクが敵</span></p>
      </div>
      <div class="panel">
        <section>
          <p>敵：${esc(replay.enemyName)}／ダメージ方式：${cfg.damageMode === 'all' ? '接敵中の全員へ' : '1 部隊だけへ'}</p>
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
        <section id="march-waits" hidden></section>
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
  const marchWaits = document.getElementById('march-waits')!;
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
    if (fieldLines.enemyRoute) {
      // 重なる区間でも、味方の矢印の両脇に敵の枠線が見える太さで描く。
      for (const u of setup.enemy.units) drawArrow(ctx, view, u.pos, plannedPath(u), MARCH_ROUTE_COLOR.enemy, 1.45);
    }
    if (fieldLines.route) {
      for (const u of setup.player.units) {
        if (!commanderOf(u)) drawArrow(ctx, view, u.pos, u.path, MARCH_ROUTE_COLOR.player);
      }
    }
    if (fieldLines.ripple) {
      for (const ripple of f.ripples) drawBattleRipple(ctx, view, ripple);
    }
    for (const u of f.units) drawUnitRanges(ctx, view, u, fieldLines, u.engaged);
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
    const waits = [];
    for (const unit of f.units) {
      const wait = unit.marchWait;
      if (!wait) continue;
      waits.push(`<li>${history.unitNames.get(unit.id)}　${esc(history.waitLabel(wait))}</li>`);
    }
    marchWaits.hidden = waits.length === 0;
    marchWaits.innerHTML = waits.length ? `<h2>進軍待機中</h2><ul class="march-waits">${waits.join('')}</ul>` : '';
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
