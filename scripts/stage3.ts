/**
 * 段階3：武将の組み合わせで勝敗が変わるかを調べる。
 * 配置と兵種はすべて標準型にそろえ、各部隊に割り当てる武将だけを変える。
 * 1. 武将の割り当てごとに、敵プリセット（プリセットの武将で動く）と戦わせる
 * 2. 武将の割り当てどうしを総当たりで戦わせる（両軍とも標準型の配置）
 */
import { makeConfig, runBattle, type ArmySetup, type BattleSetup, type UnitSetup } from '../src/core';
import { COMMANDERS } from '../src/data/commanders';
import { getPreset, mirrorArmy, PRESETS } from '../src/data/presets';

const reasonJa = { goal: '本陣到達', annihilation: '全滅', timeout: '時間切れ' } as const;
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/** 標準型の部隊 ID：前衛の槍 s1〜s4、中段の騎馬 c1・c2 と弓 a1、本陣前の騎馬 c3・弓 a2・a3 */
const REAR = new Set(['c3', 'a2', 'a3']);
const FRONT_CAVALRY = new Set(['c1', 'c2']);

interface Plan {
  name: string;
  assign: (unit: UnitSetup) => string;
}

const PLANS: Plan[] = [
  { name: '全員突撃', assign: () => 'charger' },
  { name: '全員待機', assign: () => 'waiter' },
  { name: '全員本陣狙い', assign: () => 'raider' },
  { name: '全員守将', assign: () => 'guard' },
  { name: '突撃＋本陣前は守将', assign: (u) => (REAR.has(u.id) ? 'guard' : 'charger') },
  { name: '待機＋本陣前は守将', assign: (u) => (REAR.has(u.id) ? 'guard' : 'waiter') },
  { name: '中段の騎馬が本陣狙い＋突撃＋守将', assign: (u) => (REAR.has(u.id) ? 'guard' : FRONT_CAVALRY.has(u.id) ? 'raider' : 'charger') },
];

/** 標準型の配置に武将を割り当てる（敵側の座標で作り、プレイヤー側では上下反転する） */
function army(plan: Plan, side: 'player' | 'enemy'): ArmySetup {
  const base = getPreset('standard').army;
  const units = base.units.map((u) => ({ ...u, commanderId: plan.assign(u) }));
  return side === 'enemy' ? { units } : mirrorArmy({ units });
}

function run(setup: BattleSetup) {
  return runBattle(setup, makeConfig(), COMMANDERS);
}

console.log('### 1. 武将の割り当て（プレイヤー側）と敵プリセットの対戦\n');
console.log('配置・兵種はプレイヤー側も標準型。敵プリセットは、プリセットに決めた武将で動く（標準型は「突撃＋本陣前は守将」と同じ割り当て）。\n');
console.log('| 武将の割り当て | 敵プリセット | 勝者 | 終了理由 | 時間(秒) | 残兵 P | 残兵 E | 残部隊 P/E |');
console.log('|---|---|---|---|---|---|---|---|');
for (const plan of PLANS) {
  for (const preset of PRESETS) {
    const r = run({ player: army(plan, 'player'), enemy: preset.army });
    const w = r.winner === 'draw' ? '引き分け' : r.winner === 'player' ? plan.name : preset.name;
    console.log(`| ${plan.name} | ${preset.name} | **${w}** | ${reasonJa[r.reason]} | ${r.time.toFixed(2)} | ${fmt(r.remaining.player)} | ${fmt(r.remaining.enemy)} | ${r.survivors.player}/${r.survivors.enemy} |`);
  }
}

console.log('\n### 2. 武将の割り当てどうしの総当たり\n');
console.log('両軍とも標準型の配置。行がプレイヤー側、列が敵側。マスは「勝者（終了理由 秒）」で、P はプレイヤー側（行）、E は敵側（列）の勝ち。\n');
console.log(`| プレイヤー＼敵 | ${PLANS.map((p) => p.name).join(' | ')} |`);
console.log(`|---|${PLANS.map(() => '---').join('|')}|`);
const score = new Map(PLANS.map((p) => [p.name, { win: 0, draw: 0, lose: 0 }]));
for (const p of PLANS) {
  const cells: string[] = [];
  for (const e of PLANS) {
    const r = run({ player: army(p, 'player'), enemy: army(e, 'enemy') });
    const mark = r.winner === 'draw' ? '分' : r.winner === 'player' ? 'P' : 'E';
    cells.push(`${mark}（${reasonJa[r.reason]} ${r.time.toFixed(1)}）`);
    const ps = score.get(p.name)!;
    const es = score.get(e.name)!;
    if (r.winner === 'draw') { ps.draw++; es.draw++; }
    else if (r.winner === 'player') { ps.win++; es.lose++; }
    else { ps.lose++; es.win++; }
  }
  console.log(`| ${p.name} | ${cells.join(' | ')} |`);
}

console.log('\n### 3. 総当たりの成績（プレイヤー側・敵側の両方の対戦を合算）\n');
console.log('| 武将の割り当て | 勝ち | 引き分け | 負け |');
console.log('|---|---|---|---|');
for (const [name, s] of score) console.log(`| ${name} | ${s.win} | ${s.draw} | ${s.lose} |`);
