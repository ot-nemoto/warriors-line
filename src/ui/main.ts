import './style.css';
import { EPS } from '../core/config';
import { dist, initialHeading } from '../core/geometry';
import { runBattle, type BattleEvent } from '../core/simulation';
import type { OrderIntent } from '../core/commander';
import type { BattleSetup, Frame, Reaction, Side, UnitSetup, UnitType, Vec } from '../core/types';
import { deployRange, validateArmy, validateArmyForMatch } from '../core/validate';
import { resolveTraits, TRAIT_IDS, TRAITS, traitLevelInfo, traitLevels, type TraitId, type TraitLevel } from '../core/traits';
import { aimLabel } from '../data/aims';
import { COMMANDERS, GENERAL_ID, traitInEffect, traitMark } from '../data/commanders';
import { getPreset, PRESETS } from '../data/presets';
import { drawBattleAlert, drawBattleRipple, drawInsightRange, drawUnitRanges, drawField, drawUnit, fieldLegend, setupCanvas, SIDE_COLOR, TYPE_NAME, VIEW, View } from './render';
import { showRules, traitLevelNote } from './rules';
import {
  armiesFor, configFor, defaultPlan, enemyArmyFor, FIELD_LINE_KEYS, freeDeployPoint, isTrial, loadFieldLines, loadPlan, newUnitId,
  saveFieldLines, savePlan, setMatchKind, type FieldLineVisibility, type MatchKind, type PlayerPlan,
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
  insight: '読みの範囲（選んだ部隊）',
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
/**
 * 部隊の読みの範囲（マス）。「読み」が効かない部隊（traitInEffect）や、読みが「なし」の部隊は 0
 */
const insightRangeOf = (unit: UnitSetup, cfg: { insightRange: Readonly<Record<string, number>> }) => {
  const traits = resolveTraits(unit.traits);
  return traitInEffect(traits, 'insight') ? cfg.insightRange[traits.insight] : 0;
};
/** 盤面の駒に付ける印（動き方の目立つ個性。traitMark） */
const commanderMark = (unit: UnitSetup) => traitMark(resolveTraits(unit.traits));
/** 開戦前の向き：敵陣の側 */
const startHeading = (unit: UnitSetup, side: Side) => initialHeading(unit.pos, [], side);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// ============================================================
// 設定画面
// ============================================================
function showSetup(replay?: ReturnType<typeof createReplay>): void {
  const cfg = configFor(plan);
  const view = new View(cfg);
  /** 設定画面で編集する味方の編制（試すモードなら、試すモードの編制） */
  const playerArmy = () => (isTrial(plan) ? plan.trial.player : plan.army);
  const selected = new Set(playerArmy().units.slice(0, 1).map((unit) => unit.id));
  const setupTabs = { orders: '部隊指示', enemy: '敵部隊', match: '対戦設定' };
  type SetupTab = keyof typeof setupTabs;
  const tabKeys = Object.keys(setupTabs) as SetupTab[];
  let activeTab: SetupTab = 'orders';
  let selectedEnemyId: string | undefined;
  let drag:
    | null
    | { kind: 'move'; last: Vec }
    | { kind: 'enemyMove'; last: Vec }
    | { kind: 'box'; from: Vec; to: Vec; enemy?: UnitSetup } = null;
  const setupListeners = new AbortController();
  let errors: string[] = [];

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
          <h2>部隊ごとの指示</h2>
          <p class="small">決めるのは、部隊の兵種・配置・個性だけです。戦闘が始まると、全部隊が同じ武将の判断で動き、基本は敵の本陣を目指します。</p>
          <div class="setup-tabs" role="tablist" aria-label="対戦準備">
            ${tabKeys.map((key) => `<button type="button" role="tab" id="tab-${key}" data-setup-tab="${key}"
              aria-controls="setup-${key}">${setupTabs[key]}</button>`).join('')}
          </div>
          <div id="setup-orders" role="tabpanel" aria-labelledby="tab-orders">
            <div id="unit-controls"></div>
          </div>
          <div id="setup-enemy" role="tabpanel" aria-labelledby="tab-enemy" hidden></div>
          <div id="setup-match" class="match-settings" role="tabpanel" aria-labelledby="tab-match" hidden>
            <label>対戦の種類
              <select id="match-kind">
                <option value="match">正式な対戦</option>
                <option value="trial">試す（部隊の数と敵の編制を自由に変える）</option>
              </select>
            </label>
            <p class="small" id="match-kind-note"></p>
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
  const hint = document.getElementById('hint')!;
  bindFieldLineControls(draw);
  window.addEventListener('resize', draw, { signal: setupListeners.signal });

  const enemyPreset = () => getPreset(plan.presetId);
  const enemyUnits = () => (isTrial(plan) ? plan.trial.enemy.units : enemyArmyFor(plan).units);
  const enemySelection = (units: UnitSetup[]) => units.find((unit) => unit.id === selectedEnemyId) ?? units[0];
  const hitUnit = (p: Vec, units: UnitSetup[]) =>
    [...units].reverse().find((unit) => dist(unit.pos, p) <= cfg.unitDiameter / 2);
  const unitAt = (p: Vec) => hitUnit(p, playerArmy().units);
  const enemyAt = (p: Vec) => hitUnit(p, enemyUnits());
  const selectedUnits = () => playerArmy().units.filter((unit) => selected.has(unit.id));

  function selectUnit(unit: UnitSetup): void {
    drag = null;
    selected.clear();
    selected.add(unit.id);
    activeTab = 'orders';
  }

  function selectEnemy(unit: UnitSetup): void {
    drag = null;
    selectedEnemyId = unit.id;
    activeTab = 'enemy';
  }

  const commit = () => {
    savePlan(plan);
    errors = [];
    renderPanel();
    draw();
  };

  function draw(): void {
    drawField(ctx, view, ['player', 'enemy']);
    const enemies = enemyUnits();
    const inspectedEnemy = activeTab === 'enemy' ? enemySelection(enemies) : undefined;
    for (const u of enemies) drawUnitRanges(ctx, view, u.pos, fieldLines);
    for (const u of playerArmy().units) drawUnitRanges(ctx, view, u.pos, fieldLines);
    if (fieldLines.insight) {
      if (inspectedEnemy) drawInsightRange(ctx, view, inspectedEnemy.pos, insightRangeOf(inspectedEnemy, cfg));
      if (activeTab !== 'enemy') for (const u of selectedUnits()) drawInsightRange(ctx, view, u.pos, insightRangeOf(u, cfg));
    }
    for (const u of enemies) {
      drawUnit(ctx, view, u.pos, startHeading(u, 'enemy'), 'enemy', u.type, cfg.unitStrength, {
        selected: u === inspectedEnemy,
        commanderMark: commanderMark(u),
      });
    }
    for (const u of playerArmy().units) {
      drawUnit(ctx, view, u.pos, startHeading(u, 'player'), 'player', u.type, cfg.unitStrength, {
        selected: activeTab !== 'enemy' && selected.has(u.id),
        commanderMark: commanderMark(u),
      });
    }
    if (drag?.kind === 'box') {
      const a = view.toScreen(drag.from);
      const b = view.toScreen(drag.to);
      ctx.strokeStyle = '#333';
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
      ctx.setLineDash([]);
    }
    hint.textContent = isTrial(plan)
      ? '試すモード：味方・敵ともドラッグで配置を移動できます。Shift＋クリックか、枠で囲むと複数の味方を選べます。敵部隊をタップすると兵種と個性を変えられます。'
      : '味方はドラッグで配置を移動。Shift＋クリックか、枠で囲むと複数の部隊を選べます。敵部隊をタップすると兵種と個性を確認できます。';
  }

  /** 部隊 sel をまとめて delta だけ動かす（side の配置範囲内に収め、同じ軍のほかの部隊 others と重なるなら動かさない） */
  function tryMove(sel: UnitSetup[], others: UnitSetup[], side: Side, delta: Vec): void {
    const { yMin, yMax } = deployRange(side, cfg);
    let dx = delta.x;
    let dy = delta.y;
    for (const u of sel) {
      dx = Math.min(Math.max(dx, -u.pos.x), cfg.fieldSize - u.pos.x);
      dy = Math.min(Math.max(dy, yMin - u.pos.y), yMax - u.pos.y);
    }
    const moved = sel.map((u) => ({ x: u.pos.x + dx, y: u.pos.y + dy }));
    for (const p of moved)
      for (const o of others)
        if (Math.hypot(p.x - o.pos.x, p.y - o.pos.y) < cfg.unitDiameter - EPS) return;
    sel.forEach((u, i) => (u.pos = moved[i]));
  }

  /** 選択中の味方の部隊をまとめて delta だけ動かす */
  const tryMoveSelected = (delta: Vec) => tryMove(selectedUnits(), playerArmy().units.filter((u) => !selected.has(u.id)), 'player', delta);

  /** 試すモードで、選んでいる敵の部隊を delta だけ動かす */
  function tryMoveEnemy(delta: Vec): void {
    const units = enemyUnits();
    const unit = enemySelection(units);
    if (unit) tryMove([unit], units.filter((other) => other !== unit), 'enemy', delta);
  }

  const fieldPoint = (ev: PointerEvent): Vec => {
    const r = canvas.getBoundingClientRect();
    return view.toField({ x: (ev.clientX - r.left) * view.size / r.width, y: (ev.clientY - r.top) * view.size / r.height });
  };
  const fieldDistance = (pixels: number) => pixels * view.size / (canvas.getBoundingClientRect().width * VIEW.scale);

  canvas.addEventListener('pointerdown', (ev) => {
    if (!ev.isPrimary || ev.button !== 0) return;
    canvas.setPointerCapture(ev.pointerId);
    const p = fieldPoint(ev);
    const u = unitAt(p);
    const enemy = u || ev.shiftKey ? undefined : enemyAt(p);
    if (u) {
      activeTab = 'orders';
      if (ev.shiftKey) {
        if (selected.has(u.id)) selected.delete(u.id);
        else selected.add(u.id);
      } else if (!selected.has(u.id)) {
        selected.clear();
        selected.add(u.id);
      }
      drag = selected.has(u.id) ? { kind: 'move', last: p } : null;
    } else if (enemy && isTrial(plan)) {
      selectEnemy(enemy);
      drag = { kind: 'enemyMove', last: p };
    } else {
      if (!ev.shiftKey && !enemy) selected.clear();
      drag = { kind: 'box', from: p, to: p, enemy };
    }
    renderPanel();
    draw();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!ev.isPrimary || !drag) return;
    const p = fieldPoint(ev);
    if (drag.kind === 'move') {
      tryMoveSelected({ x: p.x - drag.last.x, y: p.y - drag.last.y });
      drag.last = p;
    } else if (drag.kind === 'enemyMove') {
      tryMoveEnemy({ x: p.x - drag.last.x, y: p.y - drag.last.y });
      drag.last = p;
    } else {
      drag.to = p;
      if (dist(drag.from, p) > fieldDistance(8)) {
        if (drag.enemy) selected.clear();
        drag.enemy = undefined;
      }
    }
    draw();
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (!ev.isPrimary || !drag) return;
    const p = fieldPoint(ev);
    if (drag.kind === 'box' && drag.enemy && dist(drag.from, p) <= fieldDistance(8)) {
      selectEnemy(drag.enemy);
    } else if (drag.kind === 'box') {
      const x0 = Math.min(drag.from.x, drag.to.x), x1 = Math.max(drag.from.x, drag.to.x);
      const y0 = Math.min(drag.from.y, drag.to.y), y1 = Math.max(drag.from.y, drag.to.y);
      for (const u of playerArmy().units)
        if (u.pos.x >= x0 && u.pos.x <= x1 && u.pos.y >= y0 && u.pos.y <= y1) selected.add(u.id);
      if (selected.size) activeTab = 'orders';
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
    return `<div class="unit-grid" data-side="${side}" role="group" aria-label="${side === 'enemy' ? '敵部隊を選択' : '部隊を選択'}">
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

  /** 選択欄の選択肢。複数の部隊で値が異なるときは、先頭に「部隊ごとに異なる」を出す */
  function options(entries: [string, string][], current: string | undefined): string {
    return (current === undefined ? '<option value="" selected disabled>（部隊ごとに異なる）</option>' : '') +
      entries.map(([value, label]) => `<option value="${esc(value)}" ${current === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
  }

  function renderUnitControls(): void {
    const units = selectedUnits();
    const army = playerArmy().units;
    const target = units.length === 1 ? unitLabel(units[0], army.indexOf(units[0])) : `${units.length} 部隊`;
    unitControls.innerHTML = `
      ${unitGrid(army, 'player', (friendly) => selected.has(friendly.id))}
      ${isTrial(plan) ? trialActions('player', units.length > 0 && units.length < army.length) : ''}
      ${units.length ? `<div class="unit-properties">
        <p class="small unit-target">${esc(target)}を選択中${units.length > 1 ? '（まとめて変えられます）' : ''}</p>
        ${typeControl(units, 'unit')}
        ${traitControls(units, 'unit')}
      </div>` : '<p class="small">部隊を選ぶと、兵種・個性を変えられます。</p>'}`;
  }

  /** 兵種の選択欄。prefix は、味方（unit）と敵（enemy）の欄で id を分けるため */
  function typeControl(units: UnitSetup[], prefix: string): string {
    return `<div><label for="${prefix}-type">兵種</label> <select id="${prefix}-type" data-unit-type>
      ${options((Object.keys(TYPE_NAME) as UnitType[]).map((type) => [type, TYPE_NAME[type]]), sharedValue(units, (unit) => unit.type))}
    </select></div>`;
  }

  /** 試すモードの、部隊の追加・削除（敵はプリセットからの読み込みも）のボタン */
  function trialActions(side: Side, canRemove: boolean): string {
    const label = side === 'enemy' ? '敵の部隊' : '部隊';
    return `<div class="trial-actions">
      <button type="button" data-trial-action="add">${label}を追加</button>
      <button type="button" data-trial-action="remove"${canRemove ? '' : ' disabled'}>選んだ${label}を削除</button>
      ${side === 'enemy' ? '<button type="button" data-trial-action="preset">プリセットから読み込む</button>' : ''}
    </div>`;
  }

  /** 試すモードで、side の軍に部隊を足す（配置範囲の空いた位置に槍隊を置く）。空きがなければ足さずに undefined を返す */
  function addTrialUnit(side: Side): UnitSetup | undefined {
    if (!isTrial(plan)) return undefined;
    const army = plan.trial[side];
    const pos = freeDeployPoint(army, side, cfg);
    if (!pos) return undefined;
    const unit: UnitSetup = { id: newUnitId(army), type: 'spear', pos, path: [], reaction: 'advance', commanderId: GENERAL_ID };
    army.units.push(unit);
    return unit;
  }

  /**
   * 試すモードのボタンを押したあとに、作戦を保存して画面を作り直す。
   * 今回の操作で出たエラー（message）だけを出し（前の操作のエラーは消す。#107 のレビュー）、
   * 押したボタン（押せなくなっていれば、同じ欄の「追加」）にフォーカスを戻す（作り直すとフォーカスが外れるため）
   */
  function finishTrialAction(container: HTMLElement, action: string, message?: string): void {
    commit();
    if (message) {
      errors = [message];
      renderPanel();
    }
    const button = container.querySelector<HTMLButtonElement>(`[data-trial-action="${action}"]:not(:disabled)`)
      ?? container.querySelector<HTMLButtonElement>('[data-trial-action="add"]');
    button?.focus({ preventScroll: true });
  }

  const NO_ROOM = '配置範囲に空きがないので、部隊を追加できません。';

  /** 部隊の個性の段階（指定がなければ既定の段階） */
  const traitLevelOf = <T extends TraitId>(unit: UnitSetup, id: T): TraitLevel<T> => resolveTraits(unit.traits)[id];

  /** 部隊の個性の組み合わせで、個性 id が効くか（traitInEffect） */
  const traitApplies = (unit: UnitSetup, id: TraitId) => traitInEffect(resolveTraits(unit.traits), id);

  /** 効く条件のある個性の、条件の説明 */
  const TRAIT_CONDITION: Partial<Record<TraitId, string>> = {
    stance: '持ち場が「前へ出る」部隊',
    insight: '持ち場が「前へ出る」部隊',
    caution: '戦い方が「避ける」で、持ち場が「前へ出る」部隊',
  };

  /** 選んだ部隊に、個性が効くかどうかの注記。効かない部隊だけなら、選択欄を薄くする */
  function traitApplicability(units: UnitSetup[], id: TraitId): { inactive: boolean; note: string } {
    const condition = TRAIT_CONDITION[id];
    if (condition === undefined) return { inactive: false, note: '' };
    const applying = units.filter((unit) => traitApplies(unit, id)).length;
    if (applying === units.length) return { inactive: false, note: `効くのは${condition}。` };
    if (applying === 0) return { inactive: true, note: `${units.length > 1 ? '選んだ部隊' : 'この部隊'}には効きません（効くのは${condition}）。` };
    return { inactive: false, note: `選んだ部隊のうち、${applying} 部隊にだけ効きます（効くのは${condition}）。` };
  }

  /** 選んだ部隊の個性の選択欄。個性ごとに段階を選び、選んだ段階の説明と、効くかどうかの注記を添える */
  function traitControls(units: UnitSetup[], prefix: string): string {
    return `<fieldset class="trait-controls">
      <legend>個性</legend>
      ${TRAIT_IDS.map((id) => {
        const trait = TRAITS[id];
        const current = sharedValue(units, (unit) => traitLevelOf(unit, id));
        const { inactive, note } = traitApplicability(units, id);
        return `<div class="trait-control${inactive ? ' is-inactive' : ''}">
          <label for="${prefix}-trait-${id}">${esc(trait.name)}</label>
          <select id="${prefix}-trait-${id}" data-trait="${id}">
            ${options(traitLevels(id).map((level) => [level, `${traitLevelInfo(id, level).name}${level === trait.defaultLevel ? '（既定）' : ''}${traitLevelNote(id, level, cfg) ? `（${traitLevelNote(id, level, cfg)}）` : ''}`]), current)}
          </select>
          ${note ? `<p class="small trait-applies">${esc(note)}</p>` : ''}
          <p class="small trait-description">${esc(trait.description)}${current === undefined ? '' : ` <strong>${esc(traitLevelInfo(id, current).name)}</strong>：${esc(traitLevelInfo(id, current).description)}`}</p>
        </div>`;
      }).join('')}
    </fieldset>`;
  }

  /** 敵の部隊の個性（確認だけ。変えられない） */
  function enemyTraits(unit: UnitSetup): string {
    return `<dl class="enemy-traits"><dt>個性</dt>${TRAIT_IDS.map((id) => {
      const level = traitLevelInfo(id, traitLevelOf(unit, id));
      const applies = traitApplies(unit, id);
      return `<dd title="${esc(level.description)}"${applies ? '' : ' class="is-inactive"'}>${esc(TRAITS[id].name)}：<strong>${esc(level.name)}</strong>${applies ? '' : '（この部隊には効きません）'}</dd>`;
    }).join('')}</dl>`;
  }

  function renderEnemyControls(): void {
    const preset = enemyPreset();
    const units = enemyUnits();
    const unit = enemySelection(units);
    if (isTrial(plan)) {
      enemyControls.innerHTML = `
        <p class="small">試すモード：敵の部隊も、配置・兵種・個性を変えられます。「プリセットから読み込む」で、対戦設定で選んだプリセット（${esc(preset.name)}）に戻せます。</p>
        ${unitGrid(units, 'enemy', (enemy) => enemy === unit)}
        ${trialActions('enemy', units.length > 1)}
        ${unit ? `<div class="unit-properties">
          <p class="small unit-target">${esc(unitLabel(unit, units.indexOf(unit)))}を選択中</p>
          ${typeControl([unit], 'enemy')}
          ${traitControls([unit], 'enemy')}
        </div>` : ''}`;
      return;
    }
    enemyControls.innerHTML = `
      <p class="enemy-preset">敵プリセット <strong>${esc(preset.name)}</strong></p>
      <p class="small">${esc(preset.description)}</p>
      ${unitGrid(units, 'enemy', (enemy) => enemy === unit)}
      ${unit ? `<div class="unit-properties">
        <div>兵種 <strong>${TYPE_NAME[unit.type]}</strong></div>
        ${enemyTraits(unit)}
      </div>` : ''}`;
  }

  function renderPanel(): void {
    for (const key of tabKeys) {
      const active = activeTab === key;
      const tab = panel.querySelector<HTMLButtonElement>(`#tab-${key}`)!;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panel.querySelector<HTMLElement>(`#setup-${key}`)!.hidden = !active;
    }
    renderUnitControls();
    renderEnemyControls();
    panel.querySelector('#setup-errors')!.innerHTML = errors.length
      ? `<ul class="errors">${errors.map((error) => `<li>${esc(error)}</li>`).join('')}</ul>`
      : '';
  }

  function switchTab(tab: SetupTab): void {
    activeTab = tab;
    drag = null;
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
    const action = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-trial-action]')?.dataset.trialAction;
    if (action && isTrial(plan)) {
      const army = plan.trial.player;
      let message: string | undefined;
      if (action === 'add') {
        const unit = addTrialUnit('player');
        if (unit) selectUnit(unit);
        else message = NO_ROOM;
      } else if (action === 'remove' && selected.size < army.units.length) {
        army.units = army.units.filter((unit) => !selected.has(unit.id));
        selected.clear();
        selected.add(army.units[0].id);
      }
      finishTrialAction(unitControls, action, message);
      return;
    }
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-select-unit]');
    if (!button) return;
    const unit = playerArmy().units[Number(button.dataset.selectUnit)];
    // Shift を押しながらなら選択に加える・外す
    if ((ev as MouseEvent).shiftKey) {
      if (selected.has(unit.id)) selected.delete(unit.id);
      else selected.add(unit.id);
    } else {
      selectUnit(unit);
    }
    renderPanel();
    draw();
    unitControls.querySelector<HTMLButtonElement>(`[data-select-unit="${button.dataset.selectUnit}"]`)?.focus({ preventScroll: true });
  });
  unitControls.addEventListener('change', (ev) => {
    const control = ev.target;
    const units = selectedUnits();
    if (!(control instanceof HTMLSelectElement) || !units.length || !control.value) return;
    if (control.dataset.unitType !== undefined) for (const unit of units) unit.type = control.value as UnitType;
    else if (control.dataset.trait !== undefined && Object.hasOwn(TRAITS, control.dataset.trait)) {
      const id = control.dataset.trait as TraitId;
      if (!Object.hasOwn(TRAITS[id].levels, control.value)) return;
      for (const unit of units) unit.traits = { ...unit.traits, [id]: control.value };
    } else return;
    commit();
    unitControls.querySelector<HTMLSelectElement>(`#${control.id}`)?.focus({ preventScroll: true });
  });
  enemyControls.addEventListener('click', (ev) => {
    const action = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-trial-action]')?.dataset.trialAction;
    if (action && isTrial(plan)) {
      const army = plan.trial.enemy;
      let message: string | undefined;
      if (action === 'add') {
        const unit = addTrialUnit('enemy');
        if (unit) selectEnemy(unit);
        else message = NO_ROOM;
      } else if (action === 'remove' && army.units.length > 1) {
        const unit = enemySelection(army.units);
        army.units = army.units.filter((other) => other !== unit);
        selectedEnemyId = undefined;
      } else if (action === 'preset') {
        if (!confirm(`敵の部隊を、プリセット（${enemyPreset().name}）に戻しますか？`)) return;
        plan.trial.enemy = enemyArmyFor(plan);
        selectedEnemyId = undefined;
      }
      activeTab = 'enemy';
      finishTrialAction(enemyControls, action, message);
      return;
    }
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-select-unit]');
    if (!button) return;
    selectEnemy(enemyUnits()[Number(button.dataset.selectUnit)]);
    renderPanel();
    draw();
    enemyControls.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
  });

  enemyControls.addEventListener('change', (ev) => {
    const control = ev.target;
    const unit = enemySelection(enemyUnits());
    if (!isTrial(plan) || !(control instanceof HTMLSelectElement) || !unit || !control.value) return;
    if (control.dataset.unitType !== undefined) unit.type = control.value as UnitType;
    else if (control.dataset.trait !== undefined && Object.hasOwn(TRAITS, control.dataset.trait)) {
      const id = control.dataset.trait as TraitId;
      if (!Object.hasOwn(TRAITS[id].levels, control.value)) return;
      unit.traits = { ...unit.traits, [id]: control.value };
    } else return;
    commit();
    enemyControls.querySelector<HTMLSelectElement>(`#${control.id}`)?.focus({ preventScroll: true });
  });

  const matchKind = panel.querySelector<HTMLSelectElement>('#match-kind')!;
  const matchKindNote = panel.querySelector<HTMLElement>('#match-kind-note')!;
  const preset = panel.querySelector<HTMLSelectElement>('#preset')!;
  const damage = panel.querySelector<HTMLSelectElement>('#dmg')!;
  const rippleRadius = panel.querySelector<HTMLInputElement>('#ripple-radius')!;
  const rippleValue = panel.querySelector<HTMLOutputElement>('#ripple-radius-value')!;
  function renderMatchSettings(): void {
    matchKind.value = isTrial(plan) ? 'trial' : 'match';
    matchKindNote.textContent = isTrial(plan)
      ? '試すモードでは、両軍とも 1 部隊以上なら何部隊でも戦えます。敵の部隊も変えられます。正式な対戦の作戦はそのまま残ります。'
      : `正式な対戦では、味方は ${cfg.unitsPerSide} 部隊で、敵は選んだプリセットのまま戦います。`;
    preset.value = plan.presetId;
    damage.value = plan.damageMode;
    rippleRadius.value = String(configFor(plan).battleRippleRadius);
    rippleValue.value = `${rippleRadius.value} マス`;
  }
  matchKind.addEventListener('change', () => {
    setMatchKind(plan, matchKind.value as MatchKind);
    selected.clear();
    selected.add(playerArmy().units[0].id);
    selectedEnemyId = undefined;
    renderMatchSettings();
    commit();
  });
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
    errors = isTrial(plan)
      ? [
        ...(plan.trial.player.units.length ? [] : ['味方の部隊が 1 部隊もありません。']),
        ...(plan.trial.enemy.units.length ? [] : ['敵の部隊が 1 部隊もありません。']),
        ...validateArmy(plan.trial.player, 'player', configFor(plan), COMMANDERS),
        ...validateArmy(plan.trial.enemy, 'enemy', configFor(plan), COMMANDERS).map((error) => `敵：${error}`),
      ]
      : validateArmyForMatch(plan.army, 'player', configFor(plan), COMMANDERS);
    if (errors.length) {
      renderPanel();
      return;
    }
    savePlan(plan);
    setupListeners.abort();
    showBattle();
  });
  panel.querySelector('#reset')!.addEventListener('click', () => {
    if (!confirm('部隊の配置と個性、対戦設定を初期状態に戻しますか？（試すモードの編制も消えます）')) return;
    plan = defaultPlan();
    selectedEnemyId = undefined;
    selectUnit(playerArmy().units[0]);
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
      case 'hold': return 'その場で待つ';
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
  const enemy = getPreset(plan.presetId);
  const setup = armiesFor(plan);
  const result = runBattle(setup, cfg, COMMANDERS);
  const history = createBattleHistory(setup, historyEvents(result), cfg.dt);
  return { cfg, setup, enemyName: isTrial(plan) ? '試す（自由な編制）' : enemy.name, result, history };
}

function showBattle(replay = createReplay(), selection?: { step: number; unit: string }): void {
  const { cfg, setup, history } = replay;
  const battleMarks = new Map<string, string | undefined>([
    ...setup.player.units.map((unit) => [`P:${unit.id}`, commanderMark(unit)] as const),
    ...setup.enemy.units.map((unit) => [`E:${unit.id}`, commanderMark(unit)] as const),
  ]);
  const insightRanges = new Map<string, number>([
    ...setup.player.units.map((unit) => [`P:${unit.id}`, insightRangeOf(unit, cfg)] as const),
    ...setup.enemy.units.map((unit) => [`E:${unit.id}`, insightRangeOf(unit, cfg)] as const),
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
    if (fieldLines.insight) {
      const inspected = f.units.find((u) => u.id === inspectedUnit);
      if (inspected) drawInsightRange(ctx, view, inspected, insightRanges.get(inspected.id) ?? 0);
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
