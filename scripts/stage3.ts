/**
 * 段階3：個性の組み合わせで勝敗が変わるかを調べる。
 * 配置と兵種はすべて標準型にそろえ、各部隊の作戦（攻勢・守勢）と目標（#148）だけを変える（個性「戦い方」「待ち」の割り当ては、個性とともに削除した。#142。個性「交戦」の割り当ても、#151 で削除した）。個性「索敵時」（#157）の割り当てと、索敵時の誘い出し（#170。#158 では個性「到達後」）の割り当ても足した。
 * 1. 個性の割り当てごとに、敵プリセット（プリセットの個性で動く）と戦わせる
 * 2. 個性の割り当てどうしを総当たりで戦わせる（両軍とも標準型の配置）
 */
import { makeConfig, runBattle, type ArmySetup, type BattleSetup, type UnitSetup } from '../src/core';
import { COMMANDERS } from '../src/data/commanders';
import { getPreset, mirrorArmy, PRESET_FIELD_SIZE, PRESETS } from '../src/data/presets';

const reasonJa = { goal: '本陣到達', annihilation: '全滅', timeout: '時間切れ' } as const;
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/** 標準型の部隊 ID：前衛の槍 s1〜s4、中段の騎馬 c1・c2 と弓 a1、本陣前の騎馬 c3・弓 a2・a3 */
const REAR = new Set(['c3', 'a2', 'a3']);

interface Plan {
  name: string;
  assign: (unit: UnitSetup) => Pick<UnitSetup, 'traits' | 'operation' | 'objective'>;
}

const PUSH: Pick<UnitSetup, 'traits'> = { traits: {} };
/** 作戦「守勢」（前の版の、持ち場が「本陣の前」） */
const POST: Pick<UnitSetup, 'operation'> = { operation: 'defense' };

const PLANS: Plan[] = [
  { name: '全員押し通す', assign: () => PUSH },
  { name: '全員本陣の前', assign: () => POST },
  { name: '押し通す＋本陣前は持ち場', assign: (u) => (REAR.has(u.id) ? POST : PUSH) },
  // 指示「目標」（#148）。左右は画面の左右（どちらの軍でも x が小さい側が左）
  { name: '全員 本陣左', assign: () => ({ objective: 'left' }) },
  { name: '全員 本陣手前', assign: () => ({ objective: 'front' }) },
  { name: '左右に分ける', assign: (u) => ({ objective: u.pos.x < 5 ? 'left' : u.pos.x > 5 ? 'right' : 'base' }) },
  // 個性「索敵時」（#157）。どれも攻勢・目標「本陣」。索敵時が効くよう、指示は「軽視」（#172）
  { name: '全員 突撃', assign: () => ({ traits: { orders: 'disregard', onSight: 'attack' } }) },
  { name: '全員 有利攻', assign: () => ({ traits: { orders: 'disregard', onSight: 'favorable' } }) },
  { name: '全員 互角攻', assign: () => ({ traits: { orders: 'disregard', onSight: 'even' } }) },
  // 索敵時の誘引（#170。#158 では個性「到達後」の段階だった）
  { name: '全員 本陣左 誘引', assign: () => ({ objective: 'left', traits: { orders: 'disregard', onSight: 'lure' } }) },
  { name: '左右に分けて 誘引', assign: (u) => ({ objective: u.pos.x < 5 ? 'left' : u.pos.x > 5 ? 'right' : 'base', traits: { orders: 'disregard', onSight: 'lure' } }) },
  // 指示「忠実」は目標の地点に着くまで。着いたあとは索敵時に従う（#172）
  { name: '全員 本陣左 着いたら互角攻', assign: () => ({ objective: 'left', traits: { onSight: 'even' } }) },
];

/** 標準型の配置に個性を割り当てる（敵側の座標で作り、プレイヤー側では上下反転する）。武将はプリセットのまま */
function army(plan: Plan, side: 'player' | 'enemy'): ArmySetup {
  const base = getPreset('standard').army;
  const units = base.units.map((u) => {
    const { traits, operation, objective } = plan.assign(u);
    return { ...u, traits, operation, objective };
  });
  return side === 'enemy' ? { units } : mirrorArmy({ units });
}

function run(setup: BattleSetup) {
  // 段階3 は 10 マスの盤面で調べた記録（docs/stage3-results.md）なので、プリセットを書いた 10 マスの盤面で動かす（#203）
  // ダメージ方式も、記録したときの「接敵中の全員へ」にする（#211）
  return runBattle(setup, makeConfig({ fieldSize: PRESET_FIELD_SIZE, damageMode: 'all' }), COMMANDERS);
}

console.log('### 1. 個性の割り当て（プレイヤー側）と敵プリセットの対戦\n');
console.log('配置・兵種はプレイヤー側も標準型。敵プリセットは、プリセットに決めた個性で動く（標準型は「押し通す＋本陣前は持ち場」と同じ割り当て）。\n');
console.log('| 個性の割り当て | 敵プリセット | 勝者 | 終了理由 | 時間(秒) | 残兵 P | 残兵 E | 残部隊 P/E |');
console.log('|---|---|---|---|---|---|---|---|');
for (const plan of PLANS) {
  for (const preset of PRESETS) {
    const r = run({ player: army(plan, 'player'), enemy: preset.army });
    const w = r.winner === 'draw' ? '引き分け' : r.winner === 'player' ? plan.name : preset.name;
    console.log(`| ${plan.name} | ${preset.name} | **${w}** | ${reasonJa[r.reason]} | ${r.time.toFixed(2)} | ${fmt(r.remaining.player)} | ${fmt(r.remaining.enemy)} | ${r.survivors.player}/${r.survivors.enemy} |`);
  }
}

console.log('\n### 2. 個性の割り当てどうしの総当たり\n');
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
console.log('| 個性の割り当て | 勝ち | 引き分け | 負け |');
console.log('|---|---|---|---|');
for (const [name, s] of score) console.log(`| ${name} | ${s.win} | ${s.draw} | ${s.lose} |`);
