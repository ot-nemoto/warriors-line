/** 段階2：団子検証。団子型と標準型・分散型を攻守（プレイヤー側／敵側）両方で、両ダメージ方式で戦わせる */
import { makeConfig, runBattle, type DamageMode } from '../src/core';
import { COMMANDERS } from '../src/data/commanders';
import { getPreset, mirrorArmy, PRESET_FIELD_SIZE, PRESETS } from '../src/data/presets';

/** 段階2 は 10 マスの盤面で調べた記録（docs/stage2-results.md）なので、プリセットを書いた 10 マスの盤面で動かす（#203） */
const FIELD = { fieldSize: PRESET_FIELD_SIZE };

const reasonJa = { goal: '本陣到達', annihilation: '全滅', timeout: '時間切れ' } as const;
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

function match(pid: string, eid: string, mode: DamageMode) {
  const cfg = makeConfig({ ...FIELD, damageMode: mode });
  const r = runBattle({ player: mirrorArmy(getPreset(pid).army), enemy: getPreset(eid).army }, cfg, COMMANDERS);
  const pn = getPreset(pid).name, en = getPreset(eid).name;
  const w = r.winner === 'draw' ? '引き分け' : r.winner === 'player' ? pn : en;
  return { pn, en, w, reason: reasonJa[r.reason], time: r.time.toFixed(2), rp: fmt(r.remaining.player), re: fmt(r.remaining.enemy), sp: r.survivors.player, se: r.survivors.enemy };
}

const all = process.argv.includes('--all');
const pairs: [string, string][] = all
  ? PRESETS.flatMap((a) => PRESETS.map((b) => [a.id, b.id] as [string, string]))
  : [['dango', 'standard'], ['standard', 'dango'], ['dango', 'spread'], ['spread', 'dango']];

for (const mode of ['all', 'single'] as DamageMode[]) {
  console.log(`\n### ダメージ方式：${mode === 'all' ? '全員へ' : '1部隊だけ'}\n`);
  console.log('| プレイヤー側 (y小) | 敵側 (y大) | 勝者 | 終了理由 | 時間(秒) | 残兵 P | 残兵 E | 残部隊 P/E |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const [p, e] of pairs) {
    const m = match(p, e, mode);
    console.log(`| ${m.pn} | ${m.en} | **${m.w}** | ${m.reason} | ${m.time} | ${m.rp} | ${m.re} | ${m.sp}/${m.se} |`);
  }
}

// ---- 補助実験：団子型の配置を左右にずらす（武将はプリセットのまま）----
// 交戦位置の違いが複数接敵やダメージ方式にどう影響するかを比べる。
import type { ArmySetup } from '../src/core';
const shift = (a: ArmySetup, dx: number): ArmySetup => ({
  units: a.units.map((u) => ({ ...u, pos: { x: u.pos.x + dx, y: u.pos.y } })),
});
const multiContactSteps = (r: ReturnType<typeof runBattle>) =>
  r.frames.filter((f) => f.units.some((u) => f.units.filter((o) => o.side !== u.side && Math.hypot(o.x - u.x, o.y - u.y) <= 1 + 1e-6).length > 1)).length;

console.log('\n### 補助実験：団子型を x 方向に dx ずらした場合\n');
console.log('| 団子の側 | 相手 | dx | 全員へ：勝者 (理由, 秒, 残兵 団子/相手) | 1部隊だけ：勝者 (理由, 秒, 残兵 団子/相手) | 複数接敵ステップ数 |');
console.log('|---|---|---|---|---|---|');
for (const other of ['standard', 'spread']) {
  for (const dangoSide of ['player', 'enemy'] as const) {
    for (const dx of [-1, -0.5, 0.5, 1]) {
      const cells: string[] = [];
      let multi = 0;
      for (const mode of ['all', 'single'] as DamageMode[]) {
        const d = shift(getPreset('dango').army, dx);
        const o = getPreset(other).army;
        const setup = dangoSide === 'player' ? { player: mirrorArmy(d), enemy: o } : { player: mirrorArmy(o), enemy: d };
        const r = runBattle(setup, makeConfig({ ...FIELD, damageMode: mode }), COMMANDERS);
        const dw = r.winner === 'draw' ? '引き分け' : r.winner === dangoSide ? '団子型' : getPreset(other).name;
        const ds = dangoSide, os = dangoSide === 'player' ? 'enemy' : 'player';
        cells.push(`**${dw}** (${reasonJa[r.reason]}, ${r.time.toFixed(2)}, ${fmt(r.remaining[ds])}/${fmt(r.remaining[os])})`);
        if (mode === 'all') multi = multiContactSteps(r);
      }
      console.log(`| ${dangoSide === 'player' ? 'プレイヤー' : '敵'} | ${getPreset(other).name} | ${dx} | ${cells[0]} | ${cells[1]} | ${multi} |`);
    }
  }
}
