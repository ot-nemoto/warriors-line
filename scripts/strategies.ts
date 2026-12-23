/**
 * 作戦の総当たり（#201）：5 つの作戦（src/data/strategies.ts）どうしを戦わせ、想定した勝ち筋で勝てるかを調べる。
 * 両軍とも同じ配置のプリセットを使い、個性はすべて既定値、盤面は既定の 15 マスで、作戦と守りの数だけを変える。
 * 1. 守り 3 の 5×5（青と赤を入れ替えた対戦がそろうことと、左右を反転したときに勝者が変わるかも確かめる）
 * 2. 守りの数を変えた全組の、作戦どうしの勝敗
 * 3. 作戦と守りの数ごとの、勝ちと負けの終了理由
 * 4. 守り 3 で、戦っている部隊の数の差
 */
import {
  dist, EPS, makeConfig, roleOf, ROLES, runBattle,
  type ArmySetup, type BattleResult, type EndReason, type Role, type Side, type Winner,
} from '../src/core';
import { COMMANDERS } from '../src/data/commanders';
import { PRESETS } from '../src/data/presets';
import { applyStrategy, DEFAULT_GUARDS, MAX_GUARDS, STRATEGIES, STRATEGY_IDS, type StrategyId } from '../src/data/strategies';
import { presetArmy } from '../src/ui/state';

const cfg = makeConfig();
const REASONS: EndReason[] = ['goal', 'annihilation', 'timeout'];
const reasonJa: Record<EndReason, string> = { goal: '本陣到達', annihilation: '全滅', timeout: '時間切れ' };
const SWAPPED: Record<Winner, Winner> = { player: 'enemy', enemy: 'player', draw: 'draw' };
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
/** 数の差を見る長さ（最初の接敵からの秒数） */
const CONTACT_WINDOW = 15;

interface Entry {
  id: StrategyId;
  guards: number;
}

interface Outcome {
  winner: Winner;
  reason: EndReason;
  time: number;
  remaining: Record<Side, number>;
  survivors: Record<Side, number>;
  /** 敵の本陣に着いて勝った部隊の役割（本陣到達のときだけ。同時に着いた部隊が複数なら複数） */
  arrivals: Role[];
  /** 最初の接敵から CONTACT_WINDOW 秒間の、戦っている部隊数の平均。接敵しなければ undefined */
  engaged?: Record<Side, number>;
}

/** 作戦と守りの数の全部（専守防衛は守りの数を使わないので 1 つ） */
const ENTRIES: Entry[] = STRATEGY_IDS.flatMap((id) =>
  STRATEGIES[id].usesGuards ? Array.from({ length: MAX_GUARDS + 1 }, (_, guards) => ({ id, guards })) : [{ id, guards: DEFAULT_GUARDS }]);
const BASIC = ENTRIES.filter((entry) => entry.guards === DEFAULT_GUARDS);

function army(presetId: string, side: Side, entry: Entry): ArmySetup {
  const result = presetArmy(presetId, side);
  applyStrategy(result, side, entry, cfg.fieldSize);
  return result;
}

/** 盤面の左右を反転する（位置と、左右のある目標） */
function flipX({ units }: ArmySetup): ArmySetup {
  return {
    units: units.map((unit) => ({
      ...unit,
      pos: { ...unit.pos, x: cfg.fieldSize - unit.pos.x },
      ...(unit.objective === 'left' && { objective: 'right' as const }),
      ...(unit.objective === 'right' && { objective: 'left' as const }),
    })),
  };
}

function engagedMeans(frames: BattleResult['frames']): Outcome['engaged'] {
  const start = frames.findIndex((frame) => frame.units.some((unit) => unit.engaged));
  if (start < 0) return undefined;
  const window = frames.slice(start).filter((frame) => frame.time <= frames[start].time + CONTACT_WINDOW + EPS);
  const mean = (side: Side) =>
    window.reduce((sum, frame) => sum + frame.units.filter((unit) => unit.side === side && unit.engaged).length, 0) / window.length;
  return { player: mean('player'), enemy: mean('enemy') };
}

function fight(player: ArmySetup, enemy: ArmySetup): Outcome {
  const { winner, reason, time, remaining, survivors, frames } = runBattle({ player, enemy }, cfg, COMMANDERS);
  const setups = { player, enemy };
  const goals = { player: { x: cfg.fieldSize / 2, y: cfg.fieldSize }, enemy: { x: cfg.fieldSize / 2, y: 0 } };
  const arrivals = reason !== 'goal' ? [] : frames[frames.length - 1].units
    .filter((unit) => unit.side === winner && unit.strength > 0 && dist(unit, goals[unit.side]) <= cfg.goalRadius + EPS)
    .map((unit) => {
      // フレームの部隊 ID には、軍の印（「P:」「E:」）が付いている
      const setup = setups[unit.side].units.find(({ id }) => id === unit.id.slice(2))!;
      return roleOf(setup.operation, setup.objective);
    });
  return { winner, reason, time, remaining, survivors, arrivals, engaged: engagedMeans(frames) };
}

/** 青と赤を入れ替えた対戦の結果 */
function swap(o: Outcome): Outcome {
  const sides = (value: Record<Side, number>) => ({ player: value.enemy, enemy: value.player });
  return { ...o, winner: SWAPPED[o.winner], remaining: sides(o.remaining), survivors: sides(o.survivors), engaged: o.engaged && sides(o.engaged) };
}

const same = (a: Outcome, b: Outcome) =>
  a.winner === b.winner && a.reason === b.reason && Math.abs(a.time - b.time) < EPS &&
  Math.abs(a.remaining.player - b.remaining.player) < EPS && Math.abs(a.remaining.enemy - b.remaining.enemy) < EPS;

const keyOf = (a: Entry, b: Entry) => `${a.id}${a.guards}|${b.id}${b.guards}`;

/** 配置 presetId での全組の結果。青と赤を入れ替えた対戦は、守り 3 どうしだけ実際に戦わせて確かめ、ほかは片方の結果を入れ替えて使う */
function roundRobin(presetId: string): Map<string, Outcome> {
  const results = new Map<string, Outcome>();
  const play = (a: Entry, b: Entry) => fight(army(presetId, 'player', a), army(presetId, 'enemy', b));
  ENTRIES.forEach((a, i) => {
    for (const b of ENTRIES.slice(i)) {
      const outcome = play(a, b);
      const swapped = swap(outcome);
      if (BASIC.includes(a) && BASIC.includes(b) && !same(a === b ? outcome : play(b, a), swapped)) {
        throw new Error(`青と赤を入れ替えると結果が変わる: ${presetId} ${keyOf(a, b)}`);
      }
      results.set(keyOf(a, b), outcome);
      if (a !== b) results.set(keyOf(b, a), swapped);
    }
  });
  return results;
}

/** 件数の内訳（0 件のものは出さない） */
function breakdown(items: string[], order: string[]): string {
  return order.map((name) => ({ name, count: items.filter((item) => item === name).length }))
    .filter(({ count }) => count > 0).map(({ name, count }) => `${name} ${count}`).join('・') || '—';
}

const reasonsOf = (outcomes: Outcome[]) => breakdown(outcomes.map((o) => reasonJa[o.reason]), REASONS.map((reason) => reasonJa[reason]));
const nameOf = (id: StrategyId) => STRATEGIES[id].name;
const tableHead = (cells: string[]) => console.log(`| ${cells.join(' | ')} |\n|${'---|'.repeat(cells.length)}`);
const row = (cells: (string | number)[]) => console.log(`| ${cells.join(' | ')} |`);

const all = PRESETS.map((preset) => ({ preset, results: roundRobin(preset.id) }));

console.log(`### 1. 守り ${DEFAULT_GUARDS} の 5×5\n`);
console.log('青と赤を入れ替えた対戦も戦わせ、結果がすべてそろうことを確かめてある（そろわなければ、スクリプトが失敗する）。そのため、入れ替えた組は片方だけを載せる。「左右反転」は、盤面の左右を反転して戦わせたときの勝者で、勝者が変わった組は太字にした。残兵・残部隊は「作戦 A／作戦 B」の順。');
for (const { preset, results } of all) {
  console.log(`\n#### ${preset.name}\n`);
  tableHead(['作戦 A', '作戦 B', '勝者', '終了理由', '時間(秒)', '残兵', '残部隊', '本陣に着いた役割', '左右反転']);
  BASIC.forEach((a, i) => {
    for (const b of BASIC.slice(i)) {
      const o = results.get(keyOf(a, b))!;
      const flipped = fight(flipX(army(preset.id, 'player', a)), flipX(army(preset.id, 'enemy', b)));
      const winnerName = (winner: Winner) => (winner === 'draw' ? '引き分け' : nameOf(winner === 'player' ? a.id : b.id));
      const flippedText = `${winnerName(flipped.winner)}（${reasonJa[flipped.reason]}）`;
      row([
        nameOf(a.id), nameOf(b.id), winnerName(o.winner), reasonJa[o.reason], o.time.toFixed(1),
        `${fmt(o.remaining.player)}／${fmt(o.remaining.enemy)}`, `${o.survivors.player}／${o.survivors.enemy}`,
        o.arrivals.map((role) => ROLES[role].name).join('・') || '—',
        flipped.winner === o.winner ? flippedText : `**${flippedText}**`,
      ]);
    }
  });
}

console.log(`\n### 2. 守りの数を変えた全組の、作戦どうしの勝敗\n`);
console.log(`両軍の守りの数を、それぞれ 0〜${MAX_GUARDS} で変えた全組（専守防衛は守りの数を使わない）の合計。マスは、行の作戦から見た「勝-分-負」。同じ作戦どうしは「—」にした。`);
for (const { preset, results } of all) {
  console.log(`\n#### ${preset.name}\n`);
  tableHead(['', ...STRATEGY_IDS.map(nameOf)]);
  for (const a of STRATEGY_IDS) {
    row([nameOf(a), ...STRATEGY_IDS.map((b) => {
      if (a === b) return '—';
      const outcomes = ENTRIES.filter((x) => x.id === a).flatMap((x) => ENTRIES.filter((y) => y.id === b).map((y) => results.get(keyOf(x, y))!));
      return (['player', 'draw', 'enemy'] as const).map((winner) => outcomes.filter((o) => o.winner === winner).length).join('-');
    })]);
  }
}

console.log('\n### 3. 作戦と守りの数ごとの、勝ちと負けの終了理由\n');
console.log(`それぞれ、ほかの作戦・守りの数のすべて（${ENTRIES.length - 1} 通り。同じ作戦で守りの数が違うものも含む）と戦った成績。「本陣に着いた役割」は、本陣到達で勝った対戦で着いた部隊の数（同時に着いた部隊は、それぞれ数える）。`);
for (const { preset, results } of all) {
  console.log(`\n#### ${preset.name}\n`);
  tableHead(['作戦', '守り', '勝-分-負', '勝ちの終了理由', '本陣に着いた役割', '負けの終了理由']);
  for (const a of ENTRIES) {
    const outcomes = ENTRIES.filter((b) => b !== a).map((b) => results.get(keyOf(a, b))!);
    const wins = outcomes.filter((o) => o.winner === 'player');
    const losses = outcomes.filter((o) => o.winner === 'enemy');
    row([
      nameOf(a.id), STRATEGIES[a.id].usesGuards ? a.guards : '—', `${wins.length}-${outcomes.length - wins.length - losses.length}-${losses.length}`,
      reasonsOf(wins), breakdown(wins.flatMap((o) => o.arrivals.map((role) => ROLES[role].name)), Object.values(ROLES).map(({ name }) => name)), reasonsOf(losses),
    ]);
  }
}

console.log(`\n### 4. 戦っている部隊の数の差（守り ${DEFAULT_GUARDS}）\n`);
console.log(`最初の接敵から ${CONTACT_WINDOW} 秒間（先に終われば終わるまで）の、敵と接触している部隊の数の平均。マスは「行の作戦／列の作戦」で、行のほうが多ければ、数で上回って戦えている。`);
for (const { preset, results } of all) {
  console.log(`\n#### ${preset.name}\n`);
  tableHead(['', ...BASIC.map(({ id }) => nameOf(id))]);
  for (const a of BASIC) {
    row([nameOf(a.id), ...BASIC.map((b) => {
      const engaged = results.get(keyOf(a, b))!.engaged;
      return a === b || !engaged ? '—' : `${engaged.player.toFixed(1)}／${engaged.enemy.toFixed(1)}`;
    })]);
  }
}
