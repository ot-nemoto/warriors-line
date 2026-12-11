import type { Frame } from '../core/types';
import { TRAITS, traitLevelInfo, type TraitId, type TraitLevel } from '../core/traits';
import { aimLabel } from '../data/aims';
import {
  aimAt, battleUnitId, demoConfig, demoLevels, demoTraits, runTraitDemo, TRAIT_DEMOS, type TraitDemo,
} from '../data/traitDemos';
import { drawField, drawSightRange, drawUnit, setupCanvas, View, VIEW } from './render';
import type { GameConfig } from '../core/config';
import type { Vec } from '../core/types';

/**
 * 「戦闘の仕様」の画面の「個性の見本」（#120）。
 * 同じ場面を、左は見る部隊の個性の既定の段階（多くは「なし」）、右は選んだ段階で動かし、同じ時刻にそろえて並べて再生する。
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** コマ送りで進める・戻す長さ（戦闘の秒） */
const STEP_SECONDS = 0.5;
const REASON: Record<string, string> = { goal: '本陣に着いた', annihilation: '全滅' };
const WINNER: Record<string, string> = { player: '味方', enemy: '敵', draw: '引き分け' };
/** 個性の段階の距離の円の色（索敵範囲の橙と見分ける。rules.css の .rules-demo-range と同じ色） */
const LEVEL_RANGE_COLOR = '#2e8b57';

type DemoRun = ReturnType<typeof runTraitDemo>;

export function traitDemoSection(): string {
  return `
    <section class="rules-card rules-demo" aria-labelledby="demo-title">
      <h2 id="demo-title">個性の見本</h2>
      <p>同じ場面を、左は個性の既定の段階（多くの個性では「なし」）、右は選んだ段階で動かして並べます。丸で囲んだ部隊（見る部隊）だけに個性を付け、ほかの部隊は個性を持たず、その場にとどまるか決まった道を進みます。左右の違いが、そのまま個性の効き目です。ルールは既定の値で動かします。</p>
      <div class="rules-demo-choice row">
        <label for="demo-trait">個性</label>
        <select id="demo-trait">${TRAIT_DEMOS.map((demo) => `<option value="${demo.trait}">${esc(TRAITS[demo.trait].name)}</option>`).join('')}</select>
        <label for="demo-level">比べる段階</label>
        <select id="demo-level"></select>
      </div>
      <dl class="rules-demo-text">
        <div><dt>場面</dt><dd id="demo-scene"></dd></div>
        <div><dt>見どころ</dt><dd id="demo-point"></dd></div>
      </dl>
      <div class="rules-demo-boards">
        <figure>
          <figcaption id="demo-left-title"></figcaption>
          <canvas id="demo-left" role="img"></canvas>
          <p class="rules-demo-aim" id="demo-left-aim"></p>
        </figure>
        <figure>
          <figcaption id="demo-right-title"></figcaption>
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

/** 個性の段階の距離の円（緑の破線） */
function drawLevelRange(ctx: CanvasRenderingContext2D, view: View, center: Vec, radius: number): void {
  const c = view.toScreen(center);
  ctx.save();
  ctx.beginPath();
  ctx.arc(c.x, c.y, radius * VIEW.scale, 0, Math.PI * 2);
  ctx.strokeStyle = LEVEL_RANGE_COLOR;
  ctx.lineWidth = 2;
  ctx.setLineDash([4, 4]);
  ctx.stroke();
  ctx.restore();
}

/** 個性の見本を動かす。戻り値は止める関数 */
export function mountTraitDemo(root: HTMLElement, playbackRate: number): () => void {
  const $ = <E extends HTMLElement>(id: string) => root.querySelector<E>(`#${id}`)!;
  const traitSelect = $<HTMLSelectElement>('demo-trait');
  const levelSelect = $<HTMLSelectElement>('demo-level');
  const seek = $<HTMLInputElement>('demo-seek');
  const playBtn = $<HTMLButtonElement>('demo-play');
  const speed = $<HTMLSelectElement>('demo-speed');
  const boards = (['left', 'right'] as const).map((side) => {
    const canvas = $<HTMLCanvasElement>(`demo-${side}`);
    return { canvas, title: $(`demo-${side}-title`), aim: $(`demo-${side}-aim`), ctx: undefined as CanvasRenderingContext2D | undefined };
  });

  let demo: TraitDemo = TRAIT_DEMOS[0];
  /** 左右の盤面の段階（左は既定の段階） */
  let levels: [string, string] = ['', ''];
  let runs: [DemoRun, DemoRun] | undefined;
  let view: View | undefined;
  let t = 0;
  let playing = false;
  let lastTs: number | null = null;
  let raf = 0;

  const end = () => Math.max(runs![0].time, runs![1].time);
  const frameAt = (run: DemoRun): Frame => run.frames[Math.min(run.frames.length - 1, Math.max(0, Math.floor(t / view!.cfg.dt + 1e-9)))];
  const levelName = (lv: string) => traitLevelInfo(demo.trait, lv as TraitLevel<TraitId>).name;

  function selectDemo(trait: string): void {
    demo = TRAIT_DEMOS.find((d) => d.trait === trait) ?? TRAIT_DEMOS[0];
    levelSelect.innerHTML = demoLevels(demo).map((lv) =>
      `<option value="${lv}"${lv === demo.initialLevel ? ' selected' : ''}>${esc(levelName(lv))}</option>`).join('');
    root.querySelector('#demo-scene')!.textContent = demo.scene;
    root.querySelector('#demo-point')!.textContent = demo.point;
    selectLevel(String(demo.initialLevel));
  }

  function selectLevel(lv: string): void {
    const cfg = demoConfig(demo);
    view = new View(cfg);
    const base = TRAITS[demo.trait].defaultLevel;
    levels = [base, lv];
    runs = [runTraitDemo(demo, base as never), runTraitDemo(demo, lv as never)];
    const trait = TRAITS[demo.trait].name;
    boards[0].title.textContent = `${trait}：${levelName(base)}（${base === 'none' ? '個性なし' : '既定'}）`;
    boards[1].title.textContent = `${trait}：${levelName(lv)}`;
    boards[1].title.title = traitLevelInfo(demo.trait, lv as TraitLevel<TraitId>).description;
    for (const board of boards) {
      board.ctx = setupCanvas(board.canvas, view);
      board.canvas.style.width = '';
    }
    root.querySelector('#demo-legend')!.innerHTML = legend(cfg);
    seek.max = String(Math.round(end() / cfg.dt));
    t = 0;
    playing = false;
    render();
  }

  /** 見る部隊の索敵範囲（左右で同じ。見本の requires か、索敵の既定の段階） */
  function sightRadius(cfg: GameConfig): number {
    const sight = demoTraits(demo, levels[1] as never).sight ?? TRAITS.sight.defaultLevel;
    return cfg.sightRange[sight];
  }

  function legend(cfg: GameConfig): string {
    const parts = [
      '丸で囲んだ部隊＝見る部隊（個性を付けた部隊）。黒の点線＝見る部隊が通った道',
      `<span class="rules-demo-sight">橙の破線</span>＝見る部隊の索敵範囲（${sightRadius(cfg)} マス。見えている敵にだけ、考えて動く）`,
    ];
    if (demo.range) {
      // 凡例には半径だけを出すので、位置はどこでもよい
      const [left, right] = levels.map((lv) => demo.range!(lv as never, { x: 0, y: 0 }));
      if (demo.trait === 'protect' && levels.includes('sighted')) parts.push('「見えたらすぐ」は距離の制限がない（索敵範囲で見えたらすぐ出る）ので、円を描かない');
      const label = (left ?? right)?.label;
      const size = (side: string, lv: string, r: typeof left) => `${side}（${esc(levelName(lv))}）${r ? `${r.radius} マス` : '円なし'}`;
      if (label) parts.push(`<span class="rules-demo-range">緑の破線</span>＝それぞれの段階の${esc(label)}（${size('左', levels[0], left)}、${size('右', levels[1], right)}）`);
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
      if (self) drawSightRange(ctx!, view!, self, sightRadius(view!.cfg));
      // 守りの円は自軍の本陣が中心なので、見る部隊が全滅しても描く（見る部隊が中心の円は、range が undefined を返す）
      const range = demo.range?.(levels[i] as never, self);
      if (range) drawLevelRange(ctx!, view!, range.center, range.radius);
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
      canvas.setAttribute('aria-label', `${boards[i].title.textContent}の盤面。${aim.textContent}`);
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

  traitSelect.addEventListener('change', () => selectDemo(traitSelect.value));
  levelSelect.addEventListener('change', () => selectLevel(levelSelect.value));
  playBtn.addEventListener('click', () => {
    if (!playing && t >= end()) t = 0;
    playing = !playing;
    render();
  });
  $('demo-back').addEventListener('click', () => { playing = false; moveTo(t - STEP_SECONDS); });
  $('demo-forward').addEventListener('click', () => { playing = false; moveTo(t + STEP_SECONDS); });
  $('demo-reset').addEventListener('click', () => { playing = false; moveTo(0); });
  seek.addEventListener('input', () => { playing = false; moveTo(seek.valueAsNumber * view!.cfg.dt); });

  selectDemo(traitSelect.value);
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}
