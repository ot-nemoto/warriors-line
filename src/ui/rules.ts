import { makeConfig, type GameConfig } from '../core/config';
import { DEFAULT_OBJECTIVE, DEFAULT_ROLE, OBJECTIVE_IDS, OBJECTIVES, objectivePoint, ROLE_IDS, ROLES } from '../core/operations';
import { TRAIT_IDS, TRAITS, traitLevelInfo, traitLevels, type TraitId } from '../core/traits';
import { PROTECT_RANGE } from '../data/aims';
import './rules.css';
import { mountTraitDemo, traitDemoSection } from './traitDemo';

const NUMBER = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2 });
const fmt = (value: number) => NUMBER.format(value);
/** 個性の段階に添える数値（索敵範囲など）。添えるものがなければ空 */
export function traitLevelNote(id: TraitId, level: string, cfg: GameConfig): string {
  if (id === 'sight') return `索敵範囲 ${fmt(cfg.sightRange[level as keyof GameConfig['sightRange']])} マス`;
  if (id === 'protect') {
    return `見えている敵が自分から ${fmt(PROTECT_RANGE[level as keyof typeof PROTECT_RANGE])} マスに入ったら出る`;
  }
  return '';
}

const traitRows = (cfg: GameConfig) => `<dl class="rules-traits">${TRAIT_IDS.map((id) => {
  const trait = TRAITS[id];
  return `<dt>${trait.name}</dt><dd>${trait.description}<ul>${traitLevels(id).map((level) =>
    `<li><strong>${traitLevelInfo(id, level).name}</strong>${level === trait.defaultLevel ? '（既定）' : ''}${traitLevelNote(id, level, cfg) ? `（${traitLevelNote(id, level, cfg)}）` : ''}：${traitLevelInfo(id, level).description}</li>`).join('')}</ul></dd>`;
}).join('')}</dl>`;

/** 盤面の一辺 cfg.fieldSize での、目標の地点の座標の説明（敵の本陣を上の中央に置いた盤面） */
const objectivePoints = (cfg: GameConfig) => {
  const goal = { x: cfg.fieldSize / 2, y: cfg.fieldSize };
  const points = OBJECTIVE_IDS.flatMap((id) => {
    const p = objectivePoint(id, goal, cfg.fieldSize);
    return p ? [`${OBJECTIVES[id].name} (${fmt(p.x)}, ${fmt(p.y)})`] : [];
  });
  return `敵の本陣を (${fmt(goal.x)}, ${fmt(goal.y)}) とした盤面で、${points.join('・')}`;
};

/** 角度別ダメージの表（倍率は設定から。角度の境目は simulation の FRONT_ARC_MAX・REAR_ARC_MIN。#167） */
const angleRules = (cfg: GameConfig) => [
  { min: 0, max: 45, label: '正面', range: '0°〜45°', percent: 100 },
  { min: 46, max: 134, label: '側面', range: '46°〜134°', percent: Math.round(cfg.angleDamage.side * 100) },
  { min: 135, max: 180, label: '背面', range: '135°〜180°', percent: Math.round(cfg.angleDamage.rear * 100) },
];

export function showRules(root: HTMLElement, cfg: GameConfig, playbackRate: number): () => void {
  const ANGLE_RULES = angleRules(cfg);
  root.innerHTML = `
    <header class="rules-header">
      <a href="#">← ゲームに戻る</a>
      <h1 tabindex="-1">戦闘の仕様</h1>
    </header>

    <div class="rules-grid">
      <section class="rules-card" aria-labelledby="motion-title">
        <h2 id="motion-title">移動と旋回</h2>
        <p>1マスの移動と90度の旋回を同時に再生します。</p>
        <div class="rules-controls">
          <label for="rule-speed">試す移動速度 <output id="rule-speed-value" for="rule-speed"></output></label>
          <input id="rule-speed" type="range" min="0.2" max="2" step="0.05" value="${cfg.speed}">
          <label for="rule-playback">再生倍率</label>
          <select id="rule-playback">
            <option value="0.5">×0.5</option><option value="1" selected>×1</option>
            <option value="2">×2</option><option value="4">×4</option><option value="8">×8</option>
          </select>
        </div>
        <dl class="rules-readouts">
          <div><dt>旋回速度</dt><dd id="rule-turn-rate"></dd></div>
          <div><dt>戦闘時間</dt><dd id="rule-battle-time"></dd></div>
          <div><dt>再生時間</dt><dd id="rule-wall-time"></dd></div>
        </dl>
        <div class="rules-motion-demos" aria-hidden="true">
          <div>移動（1マス） <div class="rules-track"><i id="rule-running-unit" class="rules-token"></i></div></div>
          <div>旋回（90°） <div class="rules-turn-track"><i id="rule-turning-unit" class="rules-token"></i></div></div>
        </div>
        <div class="row">
          <button class="primary" id="rule-play" type="button">再生</button>
          <button id="rule-reset" type="button">既定値に戻す</button>
        </div>
      </section>

      <section class="rules-card" aria-labelledby="angle-title">
        <h2 id="angle-title">角度別ダメージ</h2>
        <p>攻撃を受ける部隊の正面を0°、真後ろを180°とし、攻撃する部隊がいる向きの角度で、受けるダメージが変わります。</p>
        <div class="rules-angle-layout">
          <div class="rules-angle-diagram" aria-hidden="true">
            <span>正面 0°</span>
            <div class="rules-angle-circle">
              <i class="rules-token"></i>
              <div class="rules-angle-arm"><i class="rules-attacker"></i></div>
            </div>
            <span>背面 180°</span>
          </div>
          <div class="rules-angle-controls">
            <label for="rule-angle">敵の位置 <output id="rule-angle-value" for="rule-angle"></output></label>
            <input id="rule-angle" type="range" min="0" max="180" step="1" value="0">
            <div class="rules-angle-shortcuts row">
              <button type="button" data-angle="0">正面</button>
              <button type="button" data-angle="90">側面</button>
              <button type="button" data-angle="180">背面</button>
            </div>
            <p id="rule-angle-result" aria-live="polite"></p>
          </div>
        </div>
        <table class="rules-table">
          <thead><tr><th scope="col">方向</th><th scope="col">角度</th><th scope="col">被ダメージ</th></tr></thead>
          <tbody>${ANGLE_RULES.map(rule => `<tr data-band="${rule.min}"><th scope="row">${rule.label}</th><td>${rule.range}</td><td>${rule.percent}%</td></tr>`).join('')}</tbody>
        </table>
      </section>
    </div>
${traitDemoSection()}
    <section class="rules-card rules-current" aria-labelledby="current-title">
      <h2 id="current-title">現在のルール</h2>
      <table class="rules-table">
        <tbody>
          <tr><th scope="row">盤面</th><td>縦横${cfg.fieldSize}マス。本陣は両端の中央。部隊は、自軍の端から${cfg.deployDepth}マスの中に置く。制限時間は${cfg.timeLimit}秒（両軍の本陣のあいだは、移動だけで${fmt(cfg.fieldSize / cfg.speed)}秒）。</td></tr>
          <tr><th scope="row">移動と旋回</th><td>毎秒${cfg.speed}マス。接敵後は90度に${fmt((Math.PI / 2) / cfg.combatTurnSpeed)}秒。移動の向きを変えるときは90度に${fmt((Math.PI / 2) / cfg.moveTurnSpeed)}秒で、その場で回り終えてから進む（1ステップで回り切れるゆるい曲がりは止まらない）。後退（武将が、向く敵を決めて下がらせる指示）では、向きを変えずに、敵の方を向いたまま毎秒${fmt(cfg.speed * cfg.backstepSpeedRatio)}マス（移動速度の${fmt(cfg.backstepSpeedRatio)}倍）で下がる。</td></tr>
          <tr><th scope="row">索敵と反応</th><td>武将は、部隊の索敵範囲（個性「索敵」：${traitLevels('sight').map((level) => `${traitLevelInfo('sight', level).name}：${fmt(cfg.sightRange[level])}マス`).join('、')}）で見えている敵に対してだけ考えて動く。見えていない敵には向かわず、道を選ぶときにも数えない。援護・迎撃の距離が索敵範囲より広くても、見えていない敵は数えない（援護では、味方の相手の敵のうち、見えている敵だけで見積もる）。味方の様子は、索敵範囲の外でも分かる。</td></tr>
          <tr><th scope="row">反応と接敵</th><td>部隊は、中心間${cfg.reactionRadius}マス（反応する距離。全部隊で同じ）に入った敵に反応する（戦う・通り抜ける・引く）。敵から引いている部隊は、狙っている敵が反応する距離の外へ出ても、距離の中にほかの敵がおらず、まだ下がれるなら、中心間${fmt(cfg.reactionRadius + cfg.retreatReleaseMargin)}マスより遠くなるまで引き続ける。中心間${cfg.unitDiameter}マスで接敵。接敵中の敵のうち最初に接敵した相手に旋回し、向き終えてから攻撃する。同時なら部隊の処理順で決める。</td></tr>
          <tr><th scope="row">武将</th><td>部隊は、付けた武将の判断で自動で動く（経路や反応は指示しない）。武将は${fmt(cfg.commanderDecisionInterval)}秒ごとと、接敵・撃破が起きたときに、進む先と敵への反応を決める。全部隊が同じ武将の判断を使い、役割で何を目指すかが決まる。部隊ごとの動き方の違いは、個性で決まる。</td></tr>
          <tr><th scope="row">役割</th><td>部隊（武将）ごとに選ぶ（個性とは別）。${ROLE_IDS.map((id) => `${ROLES[id].name}${id === DEFAULT_ROLE ? '（既定）' : ''}：${ROLES[id].description}`).join(' ')}</td></tr>
          <tr><th scope="row">目標</th><td>役割が正面・迂回の部隊に、役割と同じく部隊（武将）ごとに選ぶ、敵の本陣のどこから攻め込むか。正面は本陣・本陣手前・すり抜け、迂回は本陣左・本陣右・本陣手前左・本陣手前右から選ぶ（守備・予備・待ち伏せの部隊には目標がない）。地点は、${objectivePoints(cfg)}（横は、敵の本陣から盤面の端までの 8 割ずらす）。左右はどちらの軍でも画面の左右。地点のある目標を選んだ部隊は、地点へ向かい（道をふさぐ敵を少しの回り道で避けるのは、本陣へ向かうときと同じ）、地点から 0.5 マス以内に入ったら、敵の本陣へ入る（地点へは戻らない）。${OBJECTIVE_IDS.map((id) => `${OBJECTIVES[id].name}${id === DEFAULT_OBJECTIVE ? '（既定）' : ''}：${OBJECTIVES[id].description}`).join(' ')}</td></tr>
          <tr><th scope="row">個性</th><td>部隊ごとに動き方の癖を段階で選ぶ。役割や、ほかの個性によっては効かない個性がある（正面・迂回の部隊には迎撃が効かず、守備の部隊には指示・索敵時が効かない。予備・待ち伏せの部隊は、攻めに出るまでは守備、出たあとは正面と同じ。指示が「忠実」の部隊には、目標の地点に着くまで索敵時が効かない）。指定しない個性は既定の段階になる。${traitRows(cfg)}</td></tr>
          <tr><th scope="row">狼煙</th><td>接敵地点から毎秒${cfg.battleRippleSpeed}マスで広がる。最大半径は設定画面の「戦闘のルール」で${cfg.battleRippleRadius}マス。届いた部隊は${cfg.battleAlertDuration}秒間、交戦中の敵を感知する。感知した敵へどう動くか（追って援護する・その場を守る・離れる）は、武将が決める。</td></tr>
          <tr><th scope="row">味方の間隔</th><td>戦闘中は中心間${cfg.allyCollisionDistance}マス。味方2部隊の間を直進するには、その中心間が${fmt(cfg.allyCollisionDistance * 2)}マス以上必要。</td></tr>
          <tr><th scope="row">ダメージ</th><td>攻撃する1部隊につき毎秒${cfg.baseDamagePerSec}が基準。兵種で有利なら${cfg.advantageMultiplier}倍、不利ならその逆数。旋回完了後、設定画面の「ダメージ方式」に従って与える。「接敵中の敵に分ける」（既定）では、接敵中の敵の数で等分して与える。「接敵中の全員へ」では、分けずに各相手へ与える。「1 部隊だけへ」では、旋回先の相手だけに与える。どの方式でも、受けるダメージは攻撃してくる敵の全員の分を足す。受ける部隊の向きから見て、攻撃する部隊が45°以内なら正面（100%）、135°以上なら背面（${fmt(cfg.angleDamage.rear * 100)}%）、そのあいだは側面（${fmt(cfg.angleDamage.side * 100)}%）の倍率を、兵種の倍率に掛ける。</td></tr>
          <tr><th scope="row">等倍再生</th><td>実時間1秒あたり、戦闘時間${fmt(playbackRate)}秒。</td></tr>
        </tbody>
      </table>
    </section>`;

  const speed = root.querySelector<HTMLInputElement>('#rule-speed')!;
  const playback = root.querySelector<HTMLSelectElement>('#rule-playback')!;
  const runningUnit = root.querySelector<HTMLElement>('#rule-running-unit')!;
  const turningUnit = root.querySelector<HTMLElement>('#rule-turning-unit')!;
  const angle = root.querySelector<HTMLInputElement>('#rule-angle')!;
  const arm = root.querySelector<HTMLElement>('.rules-angle-arm')!;
  let animations: Animation[] = [];

  function stopDemo(): void {
    for (const animation of animations) animation.cancel();
    animations = [];
  }

  function readMotion() {
    const trial = makeConfig({ speed: speed.valueAsNumber });
    const moveTime = 1 / trial.speed;
    const turnTime = (Math.PI / 2) / trial.combatTurnSpeed;
    return { trial, moveTime, turnTime, rate: playbackRate * Number(playback.value) };
  }

  function updateMotion(): void {
    stopDemo();
    const { trial, moveTime, turnTime, rate } = readMotion();
    root.querySelector('#rule-speed-value')!.textContent = `${fmt(trial.speed)} マス/秒`;
    root.querySelector('#rule-turn-rate')!.textContent = `${fmt(trial.combatTurnSpeed * 180 / Math.PI)}°/秒`;
    root.querySelector('#rule-battle-time')!.textContent = `${fmt(moveTime)} 秒`;
    root.querySelector('#rule-wall-time')!.textContent = `${fmt(Math.max(moveTime, turnTime) / rate)} 秒`;
  }

  function updateAngle(): void {
    const degrees = angle.valueAsNumber;
    const rule = ANGLE_RULES.find(({ min, max }) => degrees >= min && degrees <= max)!;
    arm.style.transform = `rotate(${degrees}deg)`;
    root.querySelector('#rule-angle-value')!.textContent = `${degrees}°`;
    root.querySelector('#rule-angle-result')!.textContent =
      `${rule.label} ${rule.percent}% · 基本${cfg.baseDamagePerSec}/秒 → ${fmt(cfg.baseDamagePerSec * rule.percent / 100)}/秒`;
    for (const row of root.querySelectorAll<HTMLElement>('[data-band]')) {
      row.classList.toggle('is-current', Number(row.dataset.band) === rule.min);
    }
  }

  speed.addEventListener('input', updateMotion);
  playback.addEventListener('change', updateMotion);
  root.querySelector('#rule-play')!.addEventListener('click', () => {
    stopDemo();
    const { moveTime, turnTime, rate } = readMotion();
    animations = [
      runningUnit.animate([{ left: '4px' }, { left: 'calc(100% - 30px)' }], { duration: moveTime * 1000 / rate, fill: 'forwards' }),
      turningUnit.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(90deg)' }], { duration: turnTime * 1000 / rate, fill: 'forwards' }),
    ];
  });
  root.querySelector('#rule-reset')!.addEventListener('click', () => {
    speed.value = String(cfg.speed);
    playback.value = '1';
    updateMotion();
  });
  angle.addEventListener('input', updateAngle);
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-angle]')) {
    button.addEventListener('click', () => {
      angle.value = button.dataset.angle!;
      updateAngle();
    });
  }

  updateMotion();
  updateAngle();
  const stopTraitDemo = mountTraitDemo(root, playbackRate);
  return () => {
    stopDemo();
    stopTraitDemo();
  };
}
