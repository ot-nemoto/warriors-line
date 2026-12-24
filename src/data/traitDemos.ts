import { makeConfig, type GameConfig } from '../core/config';
import { runBattle, type BattleEvent } from '../core/simulation';
import { TRAITS, type TraitId, type TraitSetup } from '../core/traits';
import { DEFAULT_OBJECTIVE, DEFAULT_OPERATION, type Objective, type Operation } from '../core/operations';
import type { BattleSetup, Side, UnitSetup, UnitType, Vec } from '../core/types';
import { PROTECT_RANGE } from './aims';
import { COMMANDERS, GENERAL_ID } from './commanders';

/**
 * 個性の見本（#120）。見本ごとに、個性が効く小さな場面を持つ。
 * 見る部隊（プレイヤー側の 1 部隊）にだけ武将を付け、ほかの部隊には武将を付けない（決まった経路を進むか、その場にとどまる。例外は TraitDemo.opponents）。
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
  /**
   * 見る部隊のほかに武将を付ける、敵の部隊の id（左右で同じ作戦・個性で動く）。ふつうは付けない。
   * 誘引の見本では、迎撃で出てくる敵がいないと効き目が見えないので、守勢の敵に付ける（#158）
   */
  opponents?: readonly string[];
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
export const DEMO_TRAITS: readonly TraitId[] = Object.freeze(['sight', 'protect', 'support', 'orders', 'onSight']);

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
  scene: '槍隊（見る部隊）は、自軍の本陣から 2 マスのところに置いてある（守備なら、置いた位置が持ち場）。敵の槍隊（見る部隊と同じ兵種）が、右奥から自軍の本陣へまっすぐ向かってくる（ほかの敵には向かわない）。',
  point: '最初の値の守備で見る。迎撃の段階は、守備の部隊が迎え撃ちに出るタイミング。敵が索敵範囲（橙の円）に入って見えると、持ち場にとどまったまま、敵の方へ向きだけを変えておく。見えている敵が見る部隊の周りの緑の円の中に入ると、持ち場を出て迎え撃ちに行く（慎重は 2 マス、標準は 3 マス、積極は 4 マス）。積極の 4 マスより索敵範囲が狭い（至近・近距離）と、敵が見えてから出るので遅れる（至近では標準と同じ時刻）。早く出るほど、本陣から遠いところで敵を止める。守備では、どの索敵・迎撃の組み合わせでも敵を止める。正面にすると、迎撃は効かず、見る部隊は持ち場で待たずに敵の本陣へ向かう。本陣へ向かう敵の槍隊が見えたとき、本陣に着く前に追いつけるなら、援護で止めに戻って倒す（索敵 中距離以上）。至近・近距離では、見えたときにはもう追いつけないので、そのまま敵の本陣へ向かい、先に着いて終わる。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [subject('me', 'spear', P(5, 2), settings)] },
    enemy: { units: [march('spear', 'spear', P(9.5, 8), [OWN_BASE])] },
  }),
  duration: 20,
  // 迎撃の距離は、見る部隊から測る（#135）。見る部隊が全滅したら描かない。迎撃は守勢にだけ効くので、攻勢では描かない（#140）
  range: ({ operation, traits }, self) => (self && operation !== 'offense' ? {
    center: self, radius: PROTECT_RANGE[traits.protect ?? TRAITS.protect.defaultLevel], label: '迎え撃ちに出る距離（見る部隊から）',
  } : undefined),
  noRangeNote: '正面・迂回の盤面は、迎撃が効かない（本陣へ向かう敵を止めに戻るかは援護で決まる）ので、緑の円を描かない',
};

/** その場にとどまって戦う部隊（武将なし） */
const hold = (id: string, type: UnitType, pos: Vec): UnitSetup => ({ id, type, pos, path: [], reaction: 'hold' });

const supportDemo: TraitDemo = {
  id: 'support',
  name: '援護',
  initial: [
    { operation: 'offense', objective: 'base', traits: { support: 'danger' } },
    { operation: 'offense', objective: 'base', traits: { support: 'efficient' } },
  ],
  scene: '騎馬隊（見る部隊）の周りで、味方の槍隊が 3 か所で戦っている（どの部隊もその場で戦う）。右上（近く）では、敵の槍隊と互角に戦う。左下の自軍の本陣の近くでは、槍に強い敵の弓隊と戦い、このままでは先に倒れる。右では、敵の弓隊と戦い、このままでは先に倒れる。右の弓隊は、右の味方の方を向くので、見る部隊には背を向ける。',
  point: '最初の値の正面で見る。援護の段階は、どの戦いを先に助けるか。一番危険（左）では、自軍の本陣に一番近い左下の戦いへ向かい、弓隊を倒して（6.50 秒）味方を助ける。右の味方は 7.95 秒に倒れる。一番効率（右）では、背を向けた右の弓隊へ後ろから当たり（角度別ダメージで 1.3 倍）、倒して（6.50 秒）右の味方を助ける。左下の味方は 6.70 秒に倒れる。近くでは、一番早く着ける右上の戦いへ向かい、槍隊を倒す（6.90 秒）が、左下と右の味方は倒れる。どの段階でも、間に合わない戦いや、加わっても味方が先に倒れる戦いへは向かわない。守備にすると、迎撃で、近づいた敵を迎え撃ちに出るのが先になる。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [
      subject('me', 'cavalry', P(4.5, 3), settings),
      hold('near', 'spear', P(5.6, 3.6)), hold('base', 'spear', P(2.5, 1)), hold('far', 'spear', P(8, 3)),
    ] },
    enemy: { units: [hold('near', 'spear', P(5.6, 4.6)), hold('base', 'archer', P(2.5, 2)), hold('far', 'archer', P(7, 3))] },
  }),
  duration: 25,
};

const objectiveDemo: TraitDemo = {
  id: 'objective',
  name: '目標（攻め込む地点）',
  initial: [
    { operation: 'offense', objective: 'base', traits: {} },
    { operation: 'offense', objective: 'left', traits: {} },
  ],
  scene: '騎馬隊（見る部隊）の正面、敵の本陣の手前に敵の槍隊（騎馬に強い）がいて、その右にも敵の槍隊がいる。敵はどちらも、その場で戦う。',
  point: '最初の値（左は正面、右は迂回）で見る。指示「目標」で、どこから敵の本陣へ攻め込むかを選ぶ（目標の地点は、盤面に印で描く。本陣・本陣手前・すり抜けは正面、ほかは迂回で選ぶ。本陣とすり抜けには地点がない）。本陣（左）では、正面の槍隊が道をふさぎ、少しの回り道では避けられないので押し通そうとして、相性で負けて倒れる。本陣左（右）では、敵の本陣の左の地点 (1, 9) へ向かって正面の槍隊を避け、地点に着いたら敵の本陣へ入る。本陣右でも、右の槍隊の外側を回って着く。本陣手前では、地点 (5, 7) が正面の槍隊のすぐ前なので、ぶつかって倒れる。すり抜けでは、正面の槍隊の左脇を抜けて、敵の本陣に着く。本陣手前左では (1, 7) を経由して着き、本陣手前右では (9, 7) から敵の本陣へ向かう途中で右の槍隊にぶつかって倒れる。守備にすると、目標はなく、持ち場で待ったまま時間切れになる。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [subject('me', 'cavalry', P(5, 2), settings)] },
    enemy: { units: [hold('spear', 'spear', P(5, 7.5)), hold('right', 'spear', P(7, 8))] },
  }),
  duration: 25,
};

const onSightDemo: TraitDemo = {
  id: 'onSight',
  name: '索敵時',
  initial: [
    { operation: 'offense', objective: 'base', traits: { orders: 'faithful' } },
    { operation: 'offense', objective: 'base', traits: { orders: 'disregard', onSight: 'favorable' } },
  ],
  scene: '騎馬隊（見る部隊）の右前に敵の槍隊（騎馬に強い）、左奥に敵の弓隊（騎馬に弱い）、右奥に敵の騎馬隊（互角）がいる。敵はどれも、その場で戦う。槍隊は、はじめから見えている（索敵 近距離）。',
  point: '最初の値の正面・目標「本陣」で見る。指示が「忠実」（左）では、目標が本陣で経由する地点がないので、本陣に着くまで索敵時は効かず、どの敵にも向かわず、敵の本陣へまっすぐ向かって着く。索敵時が直進でも、同じに動く。指示が「軽視」で有利攻（右）では、槍隊には向かわず、少し進んで弓隊が見えたら向かって倒し、敵の本陣へ向かう。突撃では、一番近い槍隊へ向かい、相性で負けて倒れる。互角攻では、弓隊を倒したあと、騎馬隊が見えて向かい、時間切れまで戦う。誘引では、一番近い槍隊へ止まりながら近づくが、槍隊はその場で戦う敵で迎え撃ちに出てこないので、そのまま攻めて相性で負ける（誘引が効くのは、迎撃で出てくる守備の敵。誘引の見本で見られる）。静観では、はじめから槍隊が見えているので、その場で止まったまま時間切れになる。守備にすると、索敵時は効かず、迎撃の距離に入った槍隊を迎え撃ちに出る。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [subject('me', 'cavalry', P(5, 2), settings)] },
    enemy: { units: [hold('spear', 'spear', P(6, 4.5)), hold('archer', 'archer', P(3, 5.5)), hold('cavalry', 'cavalry', P(7.5, 6.5))] },
  }),
  duration: 25,
};

/** 指示の見本（#172）：目標の地点へ向かう途中で、道から外れた敵が見える */
const ordersDemo: TraitDemo = {
  id: 'orders',
  name: '指示',
  initial: [
    { operation: 'offense', objective: 'frontLeft', traits: { orders: 'faithful', onSight: 'attack' } },
    { operation: 'offense', objective: 'frontLeft', traits: { orders: 'disregard', onSight: 'attack' } },
  ],
  scene: '騎馬隊（見る部隊）が、目標「本陣手前左」(1, 7) を経由して、敵の本陣を目指す。地点へ向かう道から外れた右前 (5.3, 6.3) に、敵の弓隊（騎馬に弱い）がいて、少し進むと見える（索敵 近距離）。地点からは見えないが、地点から敵の本陣へ向かう途中で、また見える。右奥 (8.5, 8.5) にも敵の槍隊がいる（この場面では見えない）。敵はどちらも、その場で戦う。',
  point: '最初の値の迂回・目標「本陣手前左」・索敵時「突撃」で見る。指示は、目標の地点に着くまでの動きを決める。忠実（左）では、見えた弓隊に構わず地点へ向かい（8.0 秒に着く）、着いたあとは索敵時に従って、本陣へ向かう途中で弓隊が見えたら（10.5 秒）向かって倒し（21.0 秒）、敵の本陣に着く（25.35 秒）。軽視（右）では、地点へ向かう途中で弓隊が見えたところ（2.5 秒）で向きを変えて弓隊へ向かい、倒してから（13.0 秒）地点へ戻り、敵の本陣に着く（25.40 秒）。索敵時を直進にすると、指示によらず、弓隊に構わず敵の本陣に着く（14.25 秒）。正面・目標「本陣」にすると、経由する地点がないので、忠実では本陣に着くまで敵に構わない（道をふさぐ弓隊とは戦う）。守備にすると、指示は効かない。',
  subject: 'me',
  setup: (settings) => ({
    player: { units: [subject('me', 'cavalry', P(5, 2), settings)] },
    enemy: { units: [hold('archer', 'archer', P(5.3, 6.3)), hold('spear', 'spear', P(8.5, 8.5))] },
  }),
  duration: 30,
};

/** 索敵時の誘引の見本（#170。#158 では個性「到達後」の見本だった） */
const lureDemo: TraitDemo = {
  id: 'lure',
  name: '索敵時（誘引）',
  initial: [
    { operation: 'offense', objective: 'frontLeft', traits: { orders: 'faithful' } },
    { operation: 'offense', objective: 'frontLeft', traits: { orders: 'disregard', onSight: 'lure' } },
  ],
  scene: '騎馬隊（見る部隊）が、目標「本陣手前左」(1, 7) を経由して、敵の本陣を目指す。敵の本陣の前 (4, 8.27) で、敵の騎馬隊（見る部隊と同じ兵種）が守備で待つ（この見本だけ、敵にも武将を付ける。迎撃は標準：3 マスに入った敵を迎え撃つ）。',
  point: '最初の値の迂回・目標「本陣手前左」で見る。指示が「忠実」・索敵時が直進（左）では、地点に着いたあとも敵に構わず敵の本陣へ向かい、迎え撃ちに出た敵に先に攻められて負ける。指示が「軽視」で誘引（右）では、地点へ向かう途中で敵が見えたところで、迎撃の距離 4・3・2 マスの少し内側で止まりながら敵へ近づき、3 マスに入って敵が迎え撃ちに出てくると、敵の方を向いたまま後退して（前進の 0.7 倍の速さ）、敵を持ち場から 5 マスほど引き出してから、正面から戦う（同じ兵種なので引き分け）。突撃・互角攻では、敵が見えたらすぐ向かい、敵の持ち場の近くで正面から戦う（引き分け）。有利攻では、有利な敵がいないので、左と同じに動く。静観では、敵が見えたところで止まったまま時間切れになる。指示を「忠実」にして誘引にすると、地点 (1, 7) に着くまでは敵に構わず進み、着いてから誘い出す（敵を 5 マスほど引き出す）。正面・目標「本陣」にしても、指示が「軽視」なら誘引は効く（敵を 5 マスほど引き出す）。守備にすると、索敵時は効かない。',
  subject: 'me',
  opponents: ['guard'],
  setup: (settings) => ({
    player: { units: [subject('me', 'cavalry', P(3, 2), settings)] },
    enemy: { units: [{ id: 'guard', type: 'cavalry', pos: P(4, 8.27), path: [], reaction: 'advance', commanderId: GENERAL_ID, operation: 'defense' }] },
  }),
  duration: 25,
};

/**
 * 個性の見本の一覧（画面に出す順）。
 * 相性の見本（#121）は、動きの決まりがまだ固まっていないので外した（#131）。個性「相性」も #142 で削除した。援護の見本は、援護を時間の見積もりにして足した（#138）。指示「目標」の見本は #148、索敵時の見本は #157、到達後の見本は #158 で足した（#170 で到達後をなくし、索敵時の誘引の見本にした）。個性「交戦」（前の名前は目標）の見本・先読みの見本（#144・#146）は、交戦とともに #151 で外した
 */
export const TRAIT_DEMOS: readonly TraitDemo[] = Object.freeze([protectDemo, supportDemo, objectiveDemo, ordersDemo, onSightDemo, lureDemo]);

/** 見本の見る部隊の索敵の段階（選んでいなければ既定の段階） */
export function demoSight(traits: TraitSetup) {
  return traits.sight ?? TRAITS.sight.defaultLevel;
}

/**
 * 見本の盤面の一辺。見本は個性の効き目を見るための小さな場面なので、ゲームの盤面（#203 で 15 マス）を広げても、
 * 場面を作った 10 マスの盤面のまま動かす（docs/decisions/0030-field-size.md）
 */
export const DEMO_FIELD_SIZE = 10;

/** 見本を動かす設定。見本ではどこにでも部隊を置けるように、配置の範囲を戦場全体にする（ゲームの配置の決まりは変えない） */
export function demoConfig(demo: TraitDemo): GameConfig {
  return makeConfig({ fieldSize: DEMO_FIELD_SIZE, deployDepth: DEMO_FIELD_SIZE, timeLimit: demo.duration });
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
