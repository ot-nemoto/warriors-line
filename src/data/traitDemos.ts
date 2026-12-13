import { makeConfig, type GameConfig } from '../core/config';
import { runBattle, type BattleEvent } from '../core/simulation';
import { TRAITS, type TraitId, type TraitSetup } from '../core/traits';
import { DEFAULT_OBJECTIVE, DEFAULT_OPERATION, type Objective, type Operation } from '../core/operations';
import type { BattleSetup, Side, UnitSetup, UnitType, Vec } from '../core/types';
import { PROTECT_RANGE } from './aims';
import { COMMANDERS, GENERAL_ID } from './commanders';

/**
 * 個性の見本（#120）。見本ごとに、個性が効く小さな場面を持つ。
 * 見る部隊（プレイヤー側の 1 部隊）にだけ武将を付け、ほかの部隊には武将を付けない（決まった経路を進むか、その場にとどまる）。
 * 同じ場面を左右の盤面で、見る部隊の作戦と個性だけを変えて動かす（左右それぞれで、どの見本でも作戦と DEMO_TRAITS の個性を選べる。#131・#140）。
 * 武将の判断で動くのは見る部隊だけなので、左右の動きの差が、そのまま選んだ作戦・個性の違いの効き目になる。
 * 座標は盤面の座標（プレイヤーの本陣が (5, 0)、敵の本陣が (5, 10)）。
 */
export interface TraitDemo {
  /** 見本の id */
  id: string;
  /** 見本の名前（画面に出す） */
  name: string;
  /** 画面を開いたときの、左右の見る部隊の作戦と個性（個性は DEMO_TRAITS の個性だけを持つ。持たない個性は既定の段階） */
  initial: readonly [DemoSettings, DemoSettings];
  /** 場面の説明（どんな配置か） */
  scene: string;
  /** 見どころ（個性を変えるとどう動くか） */
  point: string;
  /** 見る部隊の id（プレイヤー側） */
  subject: string;
  /** 見る部隊の作戦と個性から、場面の配置を作る */
  setup: (settings: DemoSettings) => BattleSetup;
  /** 場面を動かす長さ（秒）。本陣への到着や全滅で先に終わることがある */
  duration: number;
  /** 見る部隊の作戦と個性 settings での、個性の届く範囲（盤面に円で描く）。self は見る部隊の今の位置（全滅していれば undefined）。描かないときは undefined */
  range?: (settings: DemoSettings, self: Vec | undefined) => DemoRange | undefined;
  /** range が円を描かない作戦・段階を選んだ盤面があるとき、凡例に出す説明 */
  noRangeNote?: string;
}

/** 見本の左右の盤面で選ぶ、見る部隊の作戦と個性 */
export interface DemoSettings {
  operation: Operation;
  /** 指示「目標」（攻勢の部隊だけに効く。#148） */
  objective: Objective;
  traits: TraitSetup;
}

/** どの見本でも、左右の盤面で選べる個性（画面の欄の順。作戦の欄はこの前に出す。#140） */
export const DEMO_TRAITS: readonly TraitId[] = Object.freeze(['sight', 'protect', 'support', 'engage']);

/** 見本の盤面に描く、個性の届く範囲 */
export interface DemoRange {
  center: Vec;
  radius: number;
  /** 円の説明（凡例に出す） */
  label: string;
}

const P = (x: number, y: number): Vec => ({ x, y });
/** 見る部隊（武将を付け、選んだ作戦と個性を持たせる） */
const subject = (id: string, type: UnitType, pos: Vec, { operation, objective, traits }: DemoSettings): UnitSetup => ({
  id, type, pos, path: [], reaction: 'advance', commanderId: GENERAL_ID, traits, operation, objective,
});
/** 決まった経路を進む部隊（武将なし）。道をふさぐ敵とだけ戦い、ほかの敵は無視して進む */
const march = (id: string, type: UnitType, pos: Vec, path: Vec[]): UnitSetup => ({ id, type, pos, path, reaction: 'pass' });

/** 迎撃の見本で、敵が向かう自軍の本陣 */
const OWN_BASE = P(5, 0);

const protectDemo: TraitDemo = {
  id: 'protect',
  name: '迎撃',
  initial: [
    { operation: 'defense', objective: 'base', traits: { sight: 'r2', protect: 'normal' } },
    { operation: 'defense', objective: 'base', traits: { sight: 'r2', protect: 'early' } },
  ],
  scene: '槍隊（見る部隊）は、自軍の本陣から 2 マスのところにいる（守勢なら、ここが持ち場）。敵の槍隊（見る部隊と同じ兵種）が、右奥から自軍の本陣へまっすぐ向かってくる（ほかの敵には向かわない）。',
  point: '最初の値の守勢で見る。迎撃の段階は、守勢の部隊が迎え撃ちに出るタイミング。敵が索敵範囲（橙の円）に入って見えると、持ち場にとどまったまま、敵の方へ向きだけを変えておく。見えている敵が見る部隊の周りの緑の円の中に入ると、持ち場を出て迎え撃ちに行く（慎重は 2 マス、標準は 3 マス、積極は 4 マス）。積極の 4 マスより索敵範囲が狭い（至近・近距離）と、敵が見えてから出るので遅れる（至近では標準と同じ時刻）。早く出るほど、本陣から遠いところで敵を止める。守勢では、どの索敵・迎撃の組み合わせでも敵を止める。攻勢にすると、迎撃は効かず、見る部隊は持ち場で待たずに敵の本陣へ向かう（敵の槍隊は止められずに自軍の本陣へ迫るが、この場面では、見る部隊が先に敵の本陣に着いて終わる）。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [subject('me', 'spear', P(5, 2), settings)] },
    enemy: { units: [march('spear', 'spear', P(9.5, 8), [OWN_BASE])] },
  }),
  duration: 20,
  // 迎撃の距離は、見る部隊から測る（#135）。見る部隊が全滅したら描かない。迎撃は守勢にだけ効くので、攻勢では描かない（#140）
  range: ({ operation, traits }, self) => (self && operation === 'defense' ? {
    center: self, radius: PROTECT_RANGE[traits.protect ?? TRAITS.protect.defaultLevel], label: '迎え撃ちに出る距離（見る部隊から）',
  } : undefined),
  noRangeNote: '攻勢の盤面は、迎撃が効かない（止めに戻らない）ので、緑の円を描かない',
};

/** その場にとどまって戦う部隊（武将なし） */
const hold = (id: string, type: UnitType, pos: Vec): UnitSetup => ({ id, type, pos, path: [], reaction: 'hold' });

const supportDemo: TraitDemo = {
  id: 'support',
  name: '援護',
  initial: [
    { operation: 'offense', objective: 'base', traits: { support: 'rescue' } },
    { operation: 'offense', objective: 'base', traits: { support: 'reinforce' } },
  ],
  scene: '騎馬隊（見る部隊）の左右に、味方の槍隊がいる（どちらもその場で戦う）。左の槍隊は、槍に強い敵の弓隊と、はじめから戦っている。右の槍隊には、槍に弱い敵の騎馬隊が奥から向かってきて、4.5 秒ごろにぶつかる。',
  point: '最初の値の攻勢で見る。左の槍隊は弓隊より先に倒れる（このままでは抜かれる）。右の槍隊は騎馬隊より後まで持ちこたえる（抜かれそうにない）。なしでは助けに行かず、敵の本陣へ向かい、左の槍隊が倒れる。救援では、自分が着くまでの時間と、加わったときに弓隊を倒しきるまでの時間を見積もり、左の槍隊が倒れる前に倒しきれるので、すぐ左の弓隊へ向かって左の槍隊を救う。そのあとは、右の槍隊は助けが要らないとみて、敵の本陣へ向かう。加勢では、左の槍隊を救ったあと、右の戦いにも加わり、敵の騎馬隊を早く倒して、右の槍隊の残兵を多く残す。守勢にすると、敵の本陣へは向かわず、迎撃の距離に入った敵を迎え撃つので、援護の段階によらず、左の弓隊と右の騎馬隊を順に倒す。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [subject('me', 'cavalry', P(5, 2.4), settings), hold('left', 'spear', P(3.5, 2.4)), hold('right', 'spear', P(6.5, 2.4))] },
    enemy: { units: [hold('archer', 'archer', P(3.5, 3.4)), march('cavalry', 'cavalry', P(6.5, 7), [P(6.5, 0)])] },
  }),
  duration: 20,
};

const engageDemo: TraitDemo = {
  id: 'engage',
  name: '交戦',
  initial: [
    { operation: 'offense', objective: 'base', traits: { engage: 'nearest' } },
    { operation: 'offense', objective: 'base', traits: { engage: 'favorable' } },
  ],
  scene: '騎馬隊（見る部隊）の左前に敵の槍隊（騎馬に強い）、右前の少し遠くに敵の弓隊（騎馬に弱い）がいる。敵はどちらも、その場で戦う。どちらの敵も、見る部隊の本陣へのまっすぐの道からは外れている。',
  point: '最初の値の攻勢で見る。本陣では、どちらの敵にも寄らず、敵の本陣へまっすぐ向かって着く。近くの敵では、一番近い左の槍隊へ向かい、相性で負けて倒れる。相性のいい敵では、近い槍隊には向かわず、右の弓隊を倒してから、相性で有利な敵が見えないので（槍隊は見えているが、目標にしない）、今いる列のまま真っすぐ前へ進み、敵陣の端（敵の本陣の 1.5 マス手前）まで来たら、敵の本陣へ向かう。索敵を至近にすると、相性のいい敵では、はじめは弓隊が見えないので真っすぐ前へ進み、少し進んで弓隊が見えたところで向かう。守勢にすると、交戦は効かず、迎撃の距離（標準は 3 マス）に入っている左の槍隊を迎え撃ちに出て、倒れる。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [subject('me', 'cavalry', P(3, 2), settings)] },
    enemy: { units: [hold('spear', 'spear', P(1.5, 4)), hold('archer', 'archer', P(5.5, 4))] },
  }),
  duration: 25,
};

const leadDemo: TraitDemo = {
  id: 'lead',
  name: '交戦（動く敵の先読み）',
  initial: [
    { operation: 'offense', objective: 'base', traits: { sight: 'r1', engage: 'nearest' } },
    { operation: 'offense', objective: 'base', traits: { sight: 'r3', engage: 'nearest' } },
  ],
  scene: '迎撃の見本と同じ場面。槍隊（見る部隊）は、自軍の本陣から 2 マスのところにいる。敵の槍隊（同じ兵種）が、右奥から自軍の本陣へまっすぐ向かってくる（ほかの敵には向かわない）。',
  point: '最初の値の攻勢・交戦「近くの敵」で見る。見る部隊は、敵が見えるまで真っすぐ前へ進み、見えたら、敵が今の向きのまま進むと見て、旋回と移動の時間を数えて、敵より先に着ける地点へ向きを変える（敵の今の位置ではなく、進む先へ向かう）。中距離（右）では、敵が早く見えるので間に合い、6.8 秒ごろに横から接敵して敵を倒す。至近（左）と近距離では、見えたときには間に合わないので、回り込まずに、敵の目的（自軍の本陣）へ真っすぐ向かうが、敵が先に本陣に着いて終わる。交戦を本陣にすると、敵に向かわず、敵より先に敵の本陣に着いて終わる。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [subject('me', 'spear', P(5, 2), settings)] },
    enemy: { units: [march('spear', 'spear', P(9.5, 8), [OWN_BASE])] },
  }),
  duration: 20,
};

const objectiveDemo: TraitDemo = {
  id: 'objective',
  name: '目標（攻め込む地点）',
  initial: [
    { operation: 'offense', objective: 'base', traits: {} },
    { operation: 'offense', objective: 'left', traits: {} },
  ],
  scene: '騎馬隊（見る部隊）の正面、敵の本陣の手前に敵の槍隊（騎馬に強い）がいて、その右にも敵の槍隊がいる。敵はどちらも、その場で戦う。',
  point: '最初の値の攻勢・交戦「本陣」で見る。指示「目標」で、どこから敵の本陣へ攻め込むかを選ぶ（目標の地点は、盤面に印で描く）。本陣（左）では、正面の槍隊が道をふさぎ、少しの回り道では避けられないので押し通そうとして、相性で負けて倒れる。本陣左（右）では、敵の本陣の左の地点 (1, 9) へ向かって正面の槍隊を避け、地点に着いたら敵の本陣へ入る。本陣右でも、右の槍隊の外側を回って着く。本陣手前では、地点 (5, 7) が正面の槍隊のすぐ前なので、ぶつかって倒れる。本陣手前左では (1, 7) を経由して着き、本陣手前右では (9, 7) から敵の本陣へ向かう途中で右の槍隊にぶつかって倒れる。守勢にすると、目標は効かず、持ち場で待ったまま時間切れになる。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [subject('me', 'cavalry', P(5, 2), settings)] },
    enemy: { units: [hold('spear', 'spear', P(5, 7.5)), hold('right', 'spear', P(7, 8))] },
  }),
  duration: 25,
};

/**
 * 個性の見本の一覧（画面に出す順）。
 * 相性の見本（#121）は、動きの決まりがまだ固まっていないので外した（#131）。個性「相性」も #142 で削除した。援護の見本は、援護を時間の見積もりにして足した（#138）。目標の見本（今の交戦の見本）は #144、先読みの見本は #146、指示「目標」の見本は #148 で足した
 */
export const TRAIT_DEMOS: readonly TraitDemo[] = Object.freeze([protectDemo, supportDemo, engageDemo, leadDemo, objectiveDemo]);

/** 見本の見る部隊の索敵の段階（選んでいなければ既定の段階） */
export function demoSight(traits: TraitSetup) {
  return traits.sight ?? TRAITS.sight.defaultLevel;
}

/** 見本を動かす設定。見本ではどこにでも部隊を置けるように、配置の範囲を戦場全体にする（ゲームの配置の決まりは変えない） */
export function demoConfig(demo: TraitDemo): GameConfig {
  const base = makeConfig();
  return makeConfig({ deployDepth: base.fieldSize, timeLimit: demo.duration });
}

/** 見本を、見る部隊の作戦・目標・個性 settings で動かす。指定しなければ、既定の作戦（攻勢）・目標（本陣） */
export function runTraitDemo(demo: TraitDemo, settings: { operation?: Operation; objective?: Objective; traits?: TraitSetup }) {
  const setup = demo.setup({ operation: settings.operation ?? DEFAULT_OPERATION, objective: settings.objective ?? DEFAULT_OBJECTIVE, traits: settings.traits ?? {} });
  return runBattle(setup, demoConfig(demo), COMMANDERS);
}

/** 戦闘の中の部隊の id（軍ごとに頭に付ける。src/core/simulation.ts と同じ） */
export function battleUnitId(side: Side, id: string): string {
  return `${side === 'player' ? 'P' : 'E'}:${id}`;
}

/**
 * 時刻 time に、部隊 unit が選んでいた狙い（指示を出していなければ undefined）。
 * 出来事は時刻の順に並ぶとは限らない（撃破はステップの終わりの時刻で、同じステップの指示より先に記録される）ので、途中で読むのをやめない。
 * 指示は時刻の順に記録されるので、time までの最後の指示が、その時刻の狙い
 */
export function aimAt(events: readonly BattleEvent[], unit: string, time: number): string | undefined {
  let aim: string | undefined;
  for (const event of events) {
    if (event.kind === 'order' && event.unit === unit && event.time <= time) aim = event.aim;
  }
  return aim;
}
