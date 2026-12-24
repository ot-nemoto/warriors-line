import type { Frame } from '../core/types';
import { TRAITS, traitLevelInfo, traitLevels, type TraitId, type TraitLevel } from '../core/traits';
import {
  DEFAULT_ROLE, OBJECTIVE_IDS, OBJECTIVES, ROLE_IDS, ROLES, isObjective, isRole, objectivePoint, roleOf, roleSetup,
} from '../core/operations';
import { enableSegmentKeys, segmented, type Segment } from './segmented';
import { aimLabel } from '../data/aims';
import {
  aimAt, battleUnitId, DEMO_TRAITS, demoConfig, demoSight, runTraitDemo, TRAIT_DEMOS, type DemoSettings, type TraitDemo,
} from '../data/traitDemos';
import { drawField, drawSightRange, drawUnit, setupCanvas, View, VIEW } from './render';
import type { GameConfig } from '../core/config';
import type { Vec } from '../core/types';

/**
 * 「戦闘の仕様」の画面の「個性の見本」（#120）。
 * 同じ場面を、左右の盤面で見る部隊の役割と個性を選んで動かし、同じ時刻にそろえて並べて再生する（左右それぞれで役割と個性を選べる。#131・#140）。
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** コマ送りで進める・戻す長さ（戦闘の秒） */
const STEP_SECONDS = 0.5;
const REASON: Record<string, string> = { goal: '本陣に着いた', annihilation: '全滅' };
const WINNER: Record<string, string> = { player: '味方', enemy: '敵', draw: '引き分け' };
/** 個性の段階の距離の円の色（索敵範囲の橙と見分ける。rules.css の .rules-demo-range と同じ色） */
const LEVEL_RANGE_COLOR = '#2e8b57';
/** 目標の地点の印の色（rules.css の .rules-demo-objective と同じ色） */
const OBJECTIVE_COLOR = '#7b3fa0';

type DemoRun = ReturnType<typeof runTraitDemo>;

export function traitDemoSection(): string {
  return `
    <section class="rules-card rules-demo" aria-labelledby="demo-title">
      <h2 id="demo-title">個性の見本</h2>
      <p>同じ場面を左右に並べ、それぞれの盤面で、丸で囲んだ部隊（見る部隊）の役割・目標と個性（${DEMO_TRAITS.map((trait) => TRAITS[trait].name).join('・')}）を選んで動かします（目標は正面・迂回のときだけ選べます）。見る部隊だけに武将と役割・目標・個性を付け、ほかの部隊は武将を付けず、その場にとどまるか決まった道を進みます（誘引の見本だけは、迎え撃ちに出てくる敵が要るので、守備の敵にも武将を付けます）。左右の違いが、そのまま選んだ役割・個性の違いの効き目です。選べない個性と、ルールは既定の値で動かします。</p>
      ${TRAIT_DEMOS.length > 1 ? `<div class="rules-demo-choice row">
        <label for="demo-trait">見本</label>
        <select id="demo-trait">${TRAIT_DEMOS.map((demo) => `<option value="${demo.id}">${esc(demo.name)}</option>`).join('')}</select>
      </div>` : ''}
      <dl class="rules-demo-text">
        <div><dt>場面</dt><dd id="demo-scene"></dd></div>
        <div><dt>見どころ</dt><dd id="demo-point"></dd></div>
      </dl>
      <div class="rules-demo-boards">
        <figure>
          <figcaption id="demo-left-title"></figcaption>
          <div class="rules-demo-pick" id="demo-left-pick"></div>
          <canvas id="demo-left" role="img"></canvas>
          <p class="rules-demo-aim" id="demo-left-aim"></p>
        </figure>
        <figure>
          <figcaption id="demo-right-title"></figcaption>
          <div class="rules-demo-pick" id="demo-right-pick"></div>
          <canvas id="demo-right" role="img"></canvas>
          <p class="rules-demo-aim" id="demo-right-aim"></p>
        </figure>
      </div>
      <p class="rules-demo-legend" id="demo-legend"></p>
      <div class="rules-demo-controls row">
        <button class="primary" id="demo-play" type="button">再生</button>
        <button id="demo-back" type="button">◀ ${STEP_SECONDS} 秒</button>
        <button id="demo-forward" type="button">${STEP_SECONDS} 秒 ▶</button>
        <button id="demo-reset" type="button">最初に戻す</button>
        <label for="demo-speed">速度</label>
        <select id="demo-speed"><option value="0.5">×0.5</option><option value="1" selected>×1</option><option value="2">×2</option></select>
        <output id="demo-clock" for="demo-seek"></output>
      </div>
      <input type="range" id="demo-seek" min="0" step="1" value="0" aria-label="見本の経過時間">
    </section>`;
}

/** 見る部隊が、最初から今のコマ current までに通った道 */
function drawTrail(ctx: CanvasRenderingContext2D, view: View, frames: readonly Frame[], unit: string, current: Frame): void {
  ctx.save();
  ctx.beginPath();
  for (const frame of frames) {
    if (frame.time > current.time) break;
    const u = frame.units.find((x) => x.id === unit);
    if (!u) break;
    const p = view.toScreen(u);
    if (frame === frames[0]) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.strokeStyle = 'rgba(17,17,17,0.45)';
  ctx.lineWidth = 2;
  ctx.setLineDash([2, 4]);
  ctx.stroke();
  ctx.restore();
}

/** 目標の地点の印（紫の×） */
function drawObjective(ctx: CanvasRenderingContext2D, view: View, point: Vec): void {
  const c = view.toScreen(point);
  const size = 0.25 * view.scale;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(c.x - size, c.y - size);
  ctx.lineTo(c.x + size, c.y + size);
  ctx.moveTo(c.x + size, c.y - size);
  ctx.lineTo(c.x - size, c.y + size);
  ctx.strokeStyle = OBJECTIVE_COLOR;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();
}

/** 見る部隊（プレイヤー側。敵の本陣は盤面の上の中央）の目標の地点。攻勢でないか、目標が本陣・すり抜けなら undefined */
function demoObjectivePoint(settings: DemoSettings, cfg: GameConfig): Vec | undefined {
  if (settings.operation !== 'offense') return undefined;
  return objectivePoint(settings.objective, { x: cfg.fieldSize / 2, y: cfg.fieldSize }, cfg.fieldSize);
}

/** 個性の段階の距離の円（緑の破線） */
function drawLevelRange(ctx: CanvasRenderingContext2D, view: View, center: Vec, radius: number): void {
  const c = view.toScreen(center);
  ctx.save();
  ctx.beginPath();
  ctx.arc(c.x, c.y, radius * view.scale, 0, Math.PI * 2);
  ctx.strokeStyle = LEVEL_RANGE_COLOR;
  ctx.lineWidth = 2;
  ctx.setLineDash([4, 4]);
  ctx.stroke();
  ctx.restore();
}

/** 個性の見本を動かす。戻り値は止める関数 */
export function mountTraitDemo(root: HTMLElement, playbackRate: number): () => void {
  const $ = <E extends HTMLElement>(id: string) => root.querySelector<E>(`#${id}`)!;
  // 見本が 1 つのときは、見本を選ぶ欄を出さない
  const traitSelect = root.querySelector<HTMLSelectElement>('#demo-trait');
  const seek = $<HTMLInputElement>('demo-seek');
  const playBtn = $<HTMLButtonElement>('demo-play');
  const speed = $<HTMLSelectElement>('demo-speed');
  const boards = (['left', 'right'] as const).map((side) => {
    const canvas = $<HTMLCanvasElement>(`demo-${side}`);
    return {
      side: side === 'left' ? '左' : '右',
      canvas, title: $(`demo-${side}-title`), pick: $(`demo-${side}-pick`), aim: $(`demo-${side}-aim`),
      ctx: undefined as CanvasRenderingContext2D | undefined,
      /** 盤面の読み上げに使う、左右と選んだ段階 */
      summary: '',
    };
  });

  let demo: TraitDemo = TRAIT_DEMOS[0];
  /** 左右の盤面の、見る部隊の作戦・目標（役割はここから出す。#199）と個性 */
  let picks: [DemoSettings, DemoSettings] = [{ operation: 'offense', objective: 'base', traits: {} }, { operation: 'offense', objective: 'base', traits: {} }];
  let runs: [DemoRun, DemoRun] | undefined;
  let view: View | undefined;
  let t = 0;
  let playing = false;
  let lastTs: number | null = null;
  let raf = 0;

  const end = () => Math.max(runs![0].time, runs![1].time);
  const frameAt = (run: DemoRun): Frame => run.frames[Math.min(run.frames.length - 1, Math.max(0, Math.floor(t / view!.cfg.dt + 1e-9)))];
  const levelName = (trait: TraitId, lv: string) => traitLevelInfo(trait, lv as TraitLevel<TraitId>).name;
  /** 個性 trait の、見る部隊の段階（選んでいなければ既定の段階） */
  const levelOf = (settings: DemoSettings, trait: TraitId): string => settings.traits[trait] ?? TRAITS[trait].defaultLevel;
  /**
   * 見る部隊の役割・目標・個性を選ぶ欄（編成の画面と同じセグメントボタン。説明文は出さない。#155）。
   * 役割・目標（人が指示するもの）と個性（部隊の癖）は、見出し付きの枠に分ける（#161）。
   * 項目名の id に左右を入れ、ボタンの組の読み上げ名を「左の役割」のようにする
   */
  function renderPick(i: number): void {
    const side = i === 0 ? 'left' : 'right';
    const settings = picks[i];
    const role = roleOf(settings.operation, settings.objective);
    const objectives = ROLES[role].objectives;
    const row = (key: string, name: string, entries: Segment[], current: string, disabled = false) =>
      `<div class="setting-row${disabled ? ' is-inactive' : ''}"><span class="setting-name" id="demo-${side}-${key}" aria-label="${boards[i].side}の${esc(name)}">${esc(name)}</span>
        ${segmented(`demo-${side}-${key}`, key, entries, current, { disabled })}</div>`;
    const entry = (value: string, label: string, isDefault: boolean): Segment => ({ value, label, title: `${label}${isDefault ? '（既定）' : ''}`, isDefault });
    const group = (legend: string, rows: string[]) =>
      `<fieldset class="rules-demo-group"><legend>${esc(legend)}</legend>${rows.join('')}</fieldset>`;
    boards[i].pick.innerHTML = [
      group('役割', [
        row('role', '役割', ROLE_IDS.map((id) => entry(id, ROLES[id].name, id === DEFAULT_ROLE)), role),
        // 目標は、役割で選べるものが違う。守備には目標がないので、守備のあいだは全部の目標を押せなくする（#148・#199）
        objectives.length
          ? row('objective', '目標', objectives.map((id) => entry(id, OBJECTIVES[id].name, id === objectives[0])), settings.objective)
          : row('objective', '目標', OBJECTIVE_IDS.map((id) => entry(id, OBJECTIVES[id].name, false)), settings.objective, true),
      ]),
      group('個性', DEMO_TRAITS.map((trait) => row(trait, TRAITS[trait].name,
        traitLevels(trait).map((lv) => entry(lv, levelName(trait, lv), lv === TRAITS[trait].defaultLevel)), levelOf(settings, trait)))),
    ].join('');
  }

  function selectDemo(id: string): void {
    demo = TRAIT_DEMOS.find((d) => d.id === id) ?? TRAIT_DEMOS[0];
    picks = [0, 1].map((i) => ({ ...demo.initial[i], traits: { ...demo.initial[i].traits } })) as [DemoSettings, DemoSettings];
    root.querySelector('#demo-scene')!.textContent = demo.scene;
    root.querySelector('#demo-point')!.textContent = demo.point;
    boards.forEach((_, i) => renderPick(i));
    rerun();
  }

  /** 左右の盤面を、今選んでいる個性で動かし直し、最初の時刻に戻す */
  function rerun(): void {
    const cfg = demoConfig(demo);
    view = new View(cfg);
    runs = [runTraitDemo(demo, picks[0]), runTraitDemo(demo, picks[1])];
    boards.forEach((board, i) => {
      // 見出しは左右だけにする（選んだ段階は、すぐ下の欄に出ている）。盤面の読み上げには、選んだ段階も入れる
      board.title.textContent = board.side;
      const traitNames = DEMO_TRAITS.map((trait) => `${TRAITS[trait].name} ${levelName(trait, levelOf(picks[i], trait))}`);
      const objectiveName = picks[i].operation === 'offense' ? [`目標 ${OBJECTIVES[picks[i].objective].name}`] : [];
      board.summary = `${board.side}（${[`役割 ${ROLES[roleOf(picks[i].operation, picks[i].objective)].name}`, ...objectiveName, ...traitNames].join('・')}）`;
      board.ctx = setupCanvas(board.canvas, view!);
      board.canvas.style.width = '';
    });
    root.querySelector('#demo-legend')!.innerHTML = legend(cfg);
    seek.max = String(Math.round(end() / cfg.dt));
    t = 0;
    playing = false;
    render();
  }

  function legend(cfg: GameConfig): string {
    const sizes = (radius: (settings: DemoSettings) => number | undefined) =>
      boards.map((board, i) => { const r = radius(picks[i]); return `${board.side} ${r === undefined ? '円なし' : `${r} マス`}`; }).join('、');
    const parts = [
      '丸で囲んだ部隊＝見る部隊（個性を付けた部隊）。黒の点線＝見る部隊が通った道',
      `<span class="rules-demo-sight">橙の破線</span>＝見る部隊の索敵範囲（${sizes((settings) => cfg.sightRange[demoSight(settings.traits)])}。見えている敵にだけ、考えて動く）`,
    ];
    if (demo.range) {
      // 凡例には半径だけを出すので、位置はどこでもよい
      const ranges = picks.map((settings) => demo.range!(settings, { x: 0, y: 0 }));
      const label = (ranges[0] ?? ranges[1])?.label;
      if (label) parts.push(`<span class="rules-demo-range">緑の破線</span>＝${esc(label)}（${sizes((settings) => demo.range!(settings, { x: 0, y: 0 })?.radius)}）`);
      if (demo.noRangeNote && ranges.some((range) => range === undefined)) parts.push(esc(demo.noRangeNote));
    }
    if (picks.some((settings) => demoObjectivePoint(settings, cfg))) {
      parts.push('<span class="rules-demo-objective">紫の×</span>＝見る部隊の目標の地点（ここを経由して敵の本陣へ入る）');
    }
    return parts.join('　');
  }

  function render(): void {
    if (!runs || !view) return;
    const subject = battleUnitId('player', demo.subject);
    runs.forEach((run, i) => {
      const { ctx, canvas, aim } = boards[i];
      const f = frameAt(run);
      drawField(ctx!, view!, []);
      const self = f.units.find((u) => u.id === subject);
      if (self) drawSightRange(ctx!, view!, self, view!.cfg.sightRange[demoSight(picks[i].traits)]);
      // 段階の距離の円（見る部隊が中心の円は、見る部隊が全滅していれば range が undefined を返す）
      const range = demo.range?.(picks[i], self);
      if (range) drawLevelRange(ctx!, view!, range.center, range.radius);
      const objective = demoObjectivePoint(picks[i], view!.cfg);
      if (objective) drawObjective(ctx!, view!, objective);
      drawTrail(ctx!, view!, run.frames, subject, f);
      for (const u of f.units) drawUnit(ctx!, view!, u, u.heading, u.side, u.type, u.strength, { selected: u.id === subject });
      const label = aimLabel(aimAt(run.events, subject, f.time));
      // 見本の時間切れは、ゲームの制限時間ではない（見本を見せる長さ）ので、勝敗を出さない
      const over = t < run.time ? ''
        : run.reason === 'timeout' ? `　／　${run.time.toFixed(1)} 秒：見本の終わり`
        : `　／　${run.time.toFixed(1)} 秒で終了：${WINNER[run.winner]}の勝ち（${REASON[run.reason]}）`;
      // 交戦中の部隊は、狙いにかかわらず目の前の敵と戦う（狙いは交戦が終わったあとの行き先）ので、交戦中かを並べて出す
      const state = self?.engaged ? '交戦中　' : '';
      aim.textContent = self ? `${state}狙い：${label ?? '—'}${over}` : `見る部隊は全滅${over}`;
      canvas.setAttribute('aria-label', `${boards[i].summary}の盤面。${aim.textContent}`);
    });
    const step = Math.round(t / view.cfg.dt);
    seek.value = String(step);
    root.querySelector('#demo-clock')!.textContent = `${t.toFixed(1)} 秒 ／ ${end().toFixed(1)} 秒`;
    playBtn.textContent = playing ? '一時停止' : '再生';
  }

  function moveTo(time: number): void {
    t = Math.min(end(), Math.max(0, time));
    if (t >= end()) playing = false;
    render();
  }

  function tick(ts: number): void {
    if (playing && lastTs !== null) moveTo(t + ((ts - lastTs) / 1000) * playbackRate * Number(speed.value));
    lastTs = ts;
    raf = requestAnimationFrame(tick);
  }

  traitSelect?.addEventListener('change', () => selectDemo(traitSelect.value));
  /** 盤面 i の見る部隊の、項目 key（役割・目標・個性）を value にし、欄を作り直して動かし直す。押したボタンにフォーカスを戻す */
  function setPick(i: number, key: string, value: string): void {
    // 選んでいるボタンを押し直しても、動かし直さない（再生を止めて最初に戻さないため。前の選択欄と同じ。#156 のレビュー）
    const current = key === 'role' ? roleOf(picks[i].operation, picks[i].objective) : key === 'objective' ? picks[i].objective : picks[i].traits[key as TraitId] ?? TRAITS[key as TraitId]?.defaultLevel;
    if (current === value) return;
    if (key === 'role') {
      if (!isRole(value)) return;
      // 役割に合う作戦と目標にする（今の目標がその役割で選べなければ、役割の既定の目標。守備は目標を使わないので、目標はそのまま）
      const setup = roleSetup(value, picks[i].objective);
      picks[i] = { ...picks[i], operation: setup.operation, objective: setup.objective ?? picks[i].objective };
    } else if (key === 'objective') {
      const role = roleOf(picks[i].operation, picks[i].objective);
      if (!isObjective(value) || !ROLES[role].objectives.includes(value)) return;
      picks[i] = { ...picks[i], objective: value };
    } else if ((DEMO_TRAITS as readonly string[]).includes(key) && Object.hasOwn(TRAITS[key as TraitId].levels, value)) {
      picks[i] = { ...picks[i], traits: { ...picks[i].traits, [key]: value } };
    } else return;
    renderPick(i);
    rerun();
    boards[i].pick.querySelector<HTMLButtonElement>(`[data-field="${CSS.escape(key)}"][data-value="${CSS.escape(value)}"]`)?.focus({ preventScroll: true });
  }

  boards.forEach((board, i) => {
    board.pick.addEventListener('click', (event) => {
      const segment = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-field][data-value]');
      if (segment && !segment.disabled) setPick(i, segment.dataset.field!, segment.dataset.value!);
    });
    enableSegmentKeys(board.pick, (key, value) => setPick(i, key, value));
  });
  playBtn.addEventListener('click', () => {
    if (!playing && t >= end()) t = 0;
    playing = !playing;
    render();
  });
  $('demo-back').addEventListener('click', () => { playing = false; moveTo(t - STEP_SECONDS); });
  $('demo-forward').addEventListener('click', () => { playing = false; moveTo(t + STEP_SECONDS); });
  $('demo-reset').addEventListener('click', () => { playing = false; moveTo(0); });
  seek.addEventListener('input', () => { playing = false; moveTo(seek.valueAsNumber * view!.cfg.dt); });

  selectDemo(traitSelect?.value ?? TRAIT_DEMOS[0].id);
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}
