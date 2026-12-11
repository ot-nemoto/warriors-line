import type { UnitOrder } from '../core/commander';
import type { TraitLevel } from '../core/traits';

/**
 * 武将の狙い（何を目指すか）。武将は判断のたびに、狙いの候補に点数を付け、一番高い狙いを選ぶ。
 * どう向かうか（道の選び方・敵を見つけたときの反応）は、選んだ狙いの中で、個性（戦い方・索敵・慎重さ）が決める。
 * 点数の基準は docs/decisions/0007-commander-aims.md、型をなくしたあとの狙いの候補は docs/decisions/0008-no-commander-types.md。
 */
export type AimId = 'defend' | 'wait' | 'support' | 'matchup' | 'post' | 'raid';

export interface AimDefinition {
  id: AimId;
  /** 行動履歴に「狙い：…」と出す名前 */
  label: string;
}

export const AIMS: Readonly<Record<AimId, AimDefinition>> = Object.freeze({
  defend: { id: 'defend', label: '自軍の本陣を守る' },
  wait: { id: 'wait', label: '時機を待つ' },
  support: { id: 'support', label: '劣勢な味方を援護する' },
  matchup: { id: 'matchup', label: '相性の良い敵を攻める' },
  post: { id: 'post', label: '持ち場を守る' },
  raid: { id: 'raid', label: '敵の本陣を目指す' },
});

/**
 * 同じ点数のときの狙いの優先順（前ほど優先）。個性で足す狙いを先に、部隊の基本の狙い（持ち場を守る・敵の本陣を目指す）を最後に置く。
 * 「自軍の本陣を守る」は先頭に置く。個性「守り」では点数がほかより高いが、守る範囲のちょうど端で同じ点数になるため。
 * 守りが「迎撃」の部隊が本陣への競争に負けそうなとき（#104）は基本の狙いと同じ点数なので、この順で、援護・相性・基本の狙いより先に選ぶ（本陣を取られると負けるため）。
 * 援護を相性より先にするのは、劣勢な味方を放っておくと、全滅（負け条件）に近づくため
 */
export const AIM_PRIORITY: readonly AimId[] = Object.freeze(['defend', 'wait', 'support', 'matchup', 'post', 'raid']);

/**
 * 個性「相性」の段階ごとの、相性で見かけの距離をずらす幅（マス）。
 * 有利な敵はこの幅だけ近く、不利な敵はこの幅だけ遠くに見て、向かう敵を選ぶ。0 なら相性を見ない
 */
export const MATCHUP_REACH: Readonly<Record<TraitLevel<'matchup'>, number>> = Object.freeze({ none: 0, m1: 1.5, m2: 3, m3: 4.5 });

/** 個性「守り」の段階ごとの、守る範囲（自軍の本陣の中心からの距離、マス）。0 なら戻らない。「迎撃」は 3 と同じ範囲に、本陣への競争の見積もり（#104）を足す */
export const PROTECT_RANGE: Readonly<Record<TraitLevel<'protect'>, number>> = Object.freeze({ none: 0, p1: 3, p2: 4, p3: 5, intercept: 5 });

/** 個性「援護」の段階ごとの、助けに行く味方までの距離（マス）。0 なら助けに行かない */
export const SUPPORT_REACH: Readonly<Record<TraitLevel<'support'>, number>> = Object.freeze({ none: 0, s1: 3, s2: 5, s3: 8 });

/**
 * 援護で劣勢を見積もるときの、相性 1 つ分の力の倍率。
 * ゲームの決まり（GameConfig.advantageMultiplier）と同じ値だが、武将の見積もりとして持つ
 */
export const SUPPORT_MATCHUP_WEIGHT = 1.5;

/** 狙いの id の名前。狙いのない指示や、知らない id なら undefined */
export function aimLabel(id: string | undefined): string | undefined {
  return id !== undefined && Object.hasOwn(AIMS, id) ? AIMS[id as AimId].label : undefined;
}

/**
 * 狙いの点数の目安。勝ち条件・負け条件にどれだけ直結するかで付ける。
 * 部隊の基本の狙い（持ち場を守る・敵の本陣を目指す）は base。個性で足す狙いは、状況に応じて base の上下に付ける（勝敗に直結するときは decisive）
 */
export const AIM_SCORE = Object.freeze({
  /** 勝ち・負けに直結する（敵の本陣に無傷で着ける、自軍の本陣が今にも落ちる） */
  decisive: 100,
  /** 部隊の基本の狙い（持ち場を守る・敵の本陣を目指す） */
  base: 50,
});

/** 狙いの候補。その狙いを選んだときに出す指示と、点数 */
export interface AimCandidate {
  aim: AimId;
  score: number;
  order: Omit<UnitOrder, 'aim'>;
}

/**
 * 点数の一番高い狙いを選び、その指示に狙いを付けて返す。同じ点数なら priority で前にある狙いを選ぶ（乱数を使わない）。
 * undefined の候補（今は選べない狙い）と、priority にない狙いの候補は数えない。選べる狙いがなければ undefined
 */
export function chooseAim(candidates: readonly (AimCandidate | undefined)[], priority: readonly AimId[]): UnitOrder | undefined {
  let best: AimCandidate | undefined;
  let bestRank = Infinity;
  for (const candidate of candidates) {
    if (!candidate || !Number.isFinite(candidate.score)) continue;
    const rank = priority.indexOf(candidate.aim);
    if (rank < 0) continue;
    if (!best || candidate.score > best.score || (candidate.score === best.score && rank < bestRank)) {
      best = candidate;
      bestRank = rank;
    }
  }
  return best && { aim: best.aim, ...best.order };
}
