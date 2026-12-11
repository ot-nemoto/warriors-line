import { makeConfig, type GameConfig } from '../core/config';
import { runBattle, type BattleEvent } from '../core/simulation';
import { TRAITS, traitLevels, type TraitId, type TraitLevel, type TraitSetup } from '../core/traits';
import type { BattleSetup, Side, UnitSetup, UnitType, Vec } from '../core/types';
import { PROTECT_RANGE, SUPPORT_REACH } from './aims';
import { COMMANDERS, GENERAL_ID } from './commanders';

/**
 * 個性の見本（#120）。個性ごとに、その個性が効く小さな場面を持つ。
 * 見る部隊（プレイヤー側の 1 部隊）にだけ武将を付け、ほかの部隊には武将を付けない（決まった経路を進むか、その場にとどまる）。
 * 武将の判断で動くのは見る部隊だけなので、見る部隊の個性を変えたときの動きの差が、そのままその個性の効き目になる。
 * 座標は盤面の座標（プレイヤーの本陣が (5, 0)、敵の本陣が (5, 10)）。
 */
export interface TraitDemo<T extends TraitId = TraitId> {
  trait: T;
  /** 画面を開いたときに比べる段階（この場面で効き目が一番よく分かる段階） */
  initialLevel: TraitLevel<T>;
  /** 場面の説明（どんな配置か） */
  scene: string;
  /** 見どころ（個性があるとどう動くか） */
  point: string;
  /** 見る部隊の id（プレイヤー側） */
  subject: string;
  /** 見る個性が効くのに必要な個性。左右の両方の見る部隊に同じだけ付ける */
  requires?: TraitSetup;
  /** 見る部隊の個性から、場面の配置を作る */
  setup: (traits: TraitSetup) => BattleSetup;
  /** 場面を動かす長さ（秒）。本陣への到着や全滅で先に終わることがある */
  duration: number;
  /** 段階 level の届く範囲（盤面に円で描く）。self は見る部隊の今の位置。描かない個性は持たない */
  range?: (level: TraitLevel<T>, self: Vec) => DemoRange | undefined;
}

/** 見本の盤面に描く、個性の届く範囲 */
export interface DemoRange {
  center: Vec;
  radius: number;
  /** 円の説明（凡例に出す） */
  label: string;
}

const P = (x: number, y: number): Vec => ({ x, y });
/** 見る部隊（武将を付け、個性を持たせる） */
const subject = (id: string, type: UnitType, pos: Vec, traits: TraitSetup): UnitSetup => ({
  id, type, pos, path: [], reaction: 'advance', commanderId: GENERAL_ID, traits,
});
/** その場にとどまる部隊（武将なし）。接敵すれば向き直って戦う */
const stay = (id: string, type: UnitType, pos: Vec): UnitSetup => ({ id, type, pos, path: [], reaction: 'hold' });
/** 決まった経路を進む部隊（武将なし）。道をふさぐ敵とだけ戦い、ほかの敵は無視して進む */
const march = (id: string, type: UnitType, pos: Vec, path: Vec[]): UnitSetup => ({ id, type, pos, path, reaction: 'pass' });

const matchupDemo: TraitDemo<'matchup'> = {
  trait: 'matchup',
  initialLevel: 'm2',
  scene: '槍隊（見る部隊）のすぐ前に、槍に強い弓隊。少し右に、槍が有利な騎馬隊。どちらの敵もその場にとどまる。',
  point: '相性がないと、敵の本陣へまっすぐ向かい、道をふさぐ弓隊とぶつかって負ける。相性があると、少し遠くても有利な騎馬隊を狙いに行って倒し、そのあと敵の本陣へ向かう。この場面では、どの段階でも騎馬隊を狙う（段階は、有利な敵をどこまで遠くから狙うかの違い）。',
  subject: 'me',
  setup: (traits) => ({
    player: { units: [subject('me', 'spear', P(5, 3), traits)] },
    enemy: { units: [stay('archer', 'archer', P(5, 5.5)), stay('cavalry', 'cavalry', P(8, 5))] },
  }),
  duration: 15,
};

const supportDemo: TraitDemo<'support'> = {
  trait: 'support',
  initialLevel: 's2',
  scene: '騎馬隊（見る部隊）の右前で、味方の槍隊が、槍に強い弓隊と戦っている（劣勢）。味方の槍隊と弓隊は、その場にとどまる。',
  point: '援護がないと、味方を置いて敵の本陣へ向かい、味方の槍隊は弓隊に倒される。援護があると、劣勢な味方の相手の弓隊へ助けに行き、弓隊を倒して味方を救う。この場面では、どの段階でも助けに行く（段階は、どこまで遠くの味方まで助けに行くかの違い）。',
  subject: 'me',
  setup: (traits) => ({
    player: { units: [subject('me', 'cavalry', P(6, 3.5), traits), stay('ally', 'spear', P(7.5, 4.5))] },
    enemy: { units: [stay('archer', 'archer', P(7.5, 5.4))] },
  }),
  duration: 15,
  range: (level, self) => ({ center: self, radius: SUPPORT_REACH[level], label: '助けに行く味方までの距離' }),
};

const protectDemo: TraitDemo<'protect'> = {
  trait: 'protect',
  initialLevel: 'p3',
  scene: '槍隊（見る部隊）は自軍の本陣のすぐ前。敵の騎馬隊が、右から自軍の本陣へ向かってくる（ほかの敵には向かわない）。',
  point: '守りがないと、敵の本陣へ向かい、敵の騎馬隊に自軍の本陣へ着かれる。守りがあると、守る範囲に入った敵を止めに戻る。段階が上がるほど守る範囲が広く、早く戻れる。この場面では、1 は戻らず、2 は戻り始めるが間に合わず、3 と迎撃は止められる。',
  subject: 'me',
  // 右から来る敵が開戦から見えるように、索敵範囲を広げる（既定の 4 マスでは、4.6 マス先の敵が見えない。#125）
  requires: { sight: 'r3' },
  setup: (traits) => ({
    player: { units: [subject('me', 'spear', P(5, 1), traits)] },
    enemy: { units: [march('cavalry', 'cavalry', P(9.5, 2), [P(5, 0)])] },
  }),
  duration: 15,
  range: (level) => ({ center: P(5, 0), radius: PROTECT_RANGE[level], label: '守る範囲（自軍の本陣から）' }),
};

/** 個性の見本の一覧（画面に出す順） */
export const TRAIT_DEMOS: readonly TraitDemo[] = Object.freeze([matchupDemo, supportDemo, protectDemo]);

/** 見本の個性で、比べる段階（既定の段階を除く。定義の順） */
export function demoLevels<T extends TraitId>(demo: TraitDemo<T>): TraitLevel<T>[] {
  return traitLevels(demo.trait).filter((level) => level !== TRAITS[demo.trait].defaultLevel);
}

/** 見本を動かす設定。見本ではどこにでも部隊を置けるように、配置の範囲を戦場全体にする（ゲームの配置の決まりは変えない） */
export function demoConfig(demo: TraitDemo): GameConfig {
  const base = makeConfig();
  return makeConfig({ deployDepth: base.fieldSize, timeLimit: demo.duration });
}

/** 見本の見る部隊の個性。必要な個性に、見る個性の段階を足す */
export function demoTraits<T extends TraitId>(demo: TraitDemo<T>, level: TraitLevel<T>): TraitSetup {
  return { ...demo.requires, [demo.trait]: level };
}

/** 見本を、見る個性の段階 level で動かす */
export function runTraitDemo<T extends TraitId>(demo: TraitDemo<T>, level: TraitLevel<T>) {
  return runBattle(demo.setup(demoTraits(demo, level)), demoConfig(demo), COMMANDERS);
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
