import { makeConfig, type GameConfig } from '../core/config';
import { runBattle, type BattleEvent } from '../core/simulation';
import { TRAITS, type TraitId, type TraitSetup } from '../core/traits';
import type { Operation } from '../core/operations';
import type { BattleSetup, Side, UnitSetup, UnitType, Vec } from '../core/types';
import { PROTECT_RANGE } from './aims';
import { COMMANDERS, GENERAL_ID } from './commanders';

/**
 * 個性の見本（#120）。見本ごとに、個性が効く小さな場面を持つ。
 * 見る部隊（プレイヤー側の 1 部隊）にだけ武将を付け、ほかの部隊には武将を付けない（決まった経路を進むか、その場にとどまる）。
 * 同じ場面を左右の盤面で、見る部隊の個性だけを変えて動かす（左右それぞれで、見本の choices の個性を選べる。#131）。
 * 武将の判断で動くのは見る部隊だけなので、左右の動きの差が、そのまま選んだ個性の違いの効き目になる。
 * 座標は盤面の座標（プレイヤーの本陣が (5, 0)、敵の本陣が (5, 10)）。
 */
export interface TraitDemo {
  /** 見本の id */
  id: string;
  /** 見本の名前（画面に出す） */
  name: string;
  /** 左右の盤面で選べる、見る部隊の個性（画面の欄の順） */
  choices: readonly TraitId[];
  /** 画面を開いたときの、左右の見る部隊の個性（choices の個性だけを持つ） */
  initial: readonly [TraitSetup, TraitSetup];
  /** 場面の説明（どんな配置か） */
  scene: string;
  /** 見どころ（個性を変えるとどう動くか） */
  point: string;
  /** 見る部隊の id（プレイヤー側） */
  subject: string;
  /** 見る部隊の個性から、場面の配置を作る */
  setup: (traits: TraitSetup) => BattleSetup;
  /** 場面を動かす長さ（秒）。本陣への到着や全滅で先に終わることがある */
  duration: number;
  /** 見る部隊の個性 traits での、個性の届く範囲（盤面に円で描く）。self は見る部隊の今の位置（全滅していれば undefined）。描かないときは undefined */
  range?: (traits: TraitSetup, self: Vec | undefined) => DemoRange | undefined;
  /** range が円を描かない段階を選んだ盤面があるとき、凡例に出す説明 */
  noRangeNote?: string;
}

/** 見本の盤面に描く、個性の届く範囲 */
export interface DemoRange {
  center: Vec;
  radius: number;
  /** 円の説明（凡例に出す） */
  label: string;
}

const P = (x: number, y: number): Vec => ({ x, y });
/** 見る部隊（武将を付け、個性を持たせる）。作戦を付けるときは operation（左右で同じにする） */
const subject = (id: string, type: UnitType, pos: Vec, traits: TraitSetup, operation?: Operation): UnitSetup => ({
  id, type, pos, path: [], reaction: 'advance', commanderId: GENERAL_ID, traits, ...(operation ? { operation } : {}),
});
/** 決まった経路を進む部隊（武将なし）。道をふさぐ敵とだけ戦い、ほかの敵は無視して進む */
const march = (id: string, type: UnitType, pos: Vec, path: Vec[]): UnitSetup => ({ id, type, pos, path, reaction: 'pass' });

/** 迎撃の見本で、敵が向かう自軍の本陣 */
const OWN_BASE = P(5, 0);

const protectDemo: TraitDemo = {
  id: 'protect',
  name: '迎撃',
  choices: ['sight', 'protect'],
  initial: [{ sight: 'r2', protect: 'normal' }, { sight: 'r2', protect: 'early' }],
  scene: '槍隊（見る部隊）は作戦「守勢」で、自軍の本陣から 2 マスの持ち場で待つ。敵の槍隊（見る部隊と同じ兵種）が、右奥から自軍の本陣へまっすぐ向かってくる（ほかの敵には向かわない）。',
  point: '迎撃の段階は、守勢の部隊が迎え撃ちに出るタイミング。敵が索敵範囲（橙の円）に入って見えると、持ち場にとどまったまま、敵の方へ向きだけを変えておく。見えている敵が見る部隊の周りの緑の円の中に入ると、持ち場を出て迎え撃ちに行く（慎重は 2 マス、標準は 3 マス、積極は 4 マス）。積極の 4 マスより索敵範囲が狭い（至近・近距離）と、敵が見えてから出るので遅れる（至近では標準と同じ時刻）。早く出るほど、本陣から遠いところで敵を止める。この場面では、どの組み合わせでも敵を止める。',
  subject: 'me',
  setup: (traits) => ({
    player: { units: [subject('me', 'spear', P(5, 2), traits, 'defense')] },
    enemy: { units: [march('spear', 'spear', P(9.5, 8), [OWN_BASE])] },
  }),
  duration: 20,
  // 迎撃の距離は、見る部隊から測る（#135）。見る部隊が全滅したら描かない
  range: (traits, self) => self && {
    center: self, radius: PROTECT_RANGE[traits.protect ?? TRAITS.protect.defaultLevel], label: '迎え撃ちに出る距離（見る部隊から）',
  },
};

/** その場にとどまって戦う部隊（武将なし） */
const hold = (id: string, type: UnitType, pos: Vec): UnitSetup => ({ id, type, pos, path: [], reaction: 'hold' });

const supportDemo: TraitDemo = {
  id: 'support',
  name: '援護',
  choices: ['support'],
  initial: [{ support: 'none' }, { support: 'rescue' }],
  scene: '味方の槍隊が、槍に強い敵の弓隊と、その場で戦っている（どちらも動かない）。騎馬隊（見る部隊）は、弓隊から 2 マス離れたところにいる。',
  point: '槍隊は弓隊より先に倒れる（このままでは抜かれる）。救援では、騎馬隊が「自分が着くまでの時間」と「加わったときに弓隊を倒しきるまでの時間」を見積もり、槍隊が倒れる前に倒しきれるので、すぐ弓隊へ向かって槍隊を救う。なしでは助けに行かず、槍隊が倒れる。加勢は、救援が要る味方には救援と同じに動く（違うのは、抜かれそうにない味方にも加わること）。',
  subject: 'me',
  setup: (traits) => ({
    player: { units: [subject('me', 'cavalry', P(3, 2.4), traits), hold('ally', 'spear', P(5, 2.4))] },
    enemy: { units: [hold('archer', 'archer', P(5, 3.4))] },
  }),
  duration: 20,
};

const reinforceDemo: TraitDemo = {
  id: 'reinforce',
  name: '加勢',
  choices: ['support'],
  initial: [{ support: 'rescue' }, { support: 'reinforce' }],
  scene: '味方の槍隊が、槍に弱い敵の騎馬隊と、その場で戦っている（どちらも動かない）。騎馬隊（見る部隊）は、敵の騎馬隊から 2 マス離れたところにいる。',
  point: '槍隊は騎馬隊より後まで持ちこたえる（抜かれそうにない）。救援では、助けは要らないとみて、見る部隊は敵の本陣へ向かう。加勢では、戦いが終わる前に着けるので加わり、敵の騎馬隊を早く倒して、味方の槍隊の残兵を多く残す。その代わり、加わっているあいだは敵の本陣へ向かわない。',
  subject: 'me',
  setup: (traits) => ({
    player: { units: [subject('me', 'cavalry', P(3, 2.4), traits), hold('ally', 'spear', P(5, 2.4))] },
    enemy: { units: [hold('cavalry', 'cavalry', P(5, 3.4))] },
  }),
  duration: 20,
};

/**
 * 個性の見本の一覧（画面に出す順）。
 * 相性の見本（#121）は、動きの決まりがまだ固まっていないので外した（#131。個性そのものは残す）。援護・加勢の見本は、援護を時間の見積もりにして足した（#138）
 */
export const TRAIT_DEMOS: readonly TraitDemo[] = Object.freeze([protectDemo, supportDemo, reinforceDemo]);

/** 見本の見る部隊の索敵の段階（選んでいなければ既定の段階） */
export function demoSight(traits: TraitSetup) {
  return traits.sight ?? TRAITS.sight.defaultLevel;
}

/** 見本を動かす設定。見本ではどこにでも部隊を置けるように、配置の範囲を戦場全体にする（ゲームの配置の決まりは変えない） */
export function demoConfig(demo: TraitDemo): GameConfig {
  const base = makeConfig();
  return makeConfig({ deployDepth: base.fieldSize, timeLimit: demo.duration });
}

/** 見本を、見る部隊の個性 traits で動かす */
export function runTraitDemo(demo: TraitDemo, traits: TraitSetup) {
  return runBattle(demo.setup(traits), demoConfig(demo), COMMANDERS);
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
