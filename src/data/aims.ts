import type { UnitOrder } from '../core/commander';
import type { TraitLevel } from '../core/traits';

/**
 * 武将の狙い（何を目指すか）。武将は判断のたびに、狙いの候補に点数を付け、一番高い狙いを選ぶ。
 * どう向かうか（道の選び方・敵を見つけたときの反応）は、選んだ狙いの中で、型と個性（読み・慎重さ）が決める。
 * 点数の基準は docs/decisions/0007-commander-aims.md。
 */
export type AimId = 'matchup' | 'strike' | 'raid' | 'wait' | 'defend';

export interface AimDefinition {
  id: AimId;
  /** 行動履歴に「狙い：…」と出す名前 */
  label: string;
}

export const AIMS: Readonly<Record<AimId, AimDefinition>> = Object.freeze({
  matchup: { id: 'matchup', label: '相性の良い敵を攻める' },
  strike: { id: 'strike', label: '近くの敵を討つ' },
  raid: { id: 'raid', label: '敵の本陣を目指す' },
  wait: { id: 'wait', label: '時機を待つ' },
  defend: { id: 'defend', label: '自軍の本陣を守る' },
});

/**
 * 個性「相性」の段階ごとの、相性で見かけの距離をずらす幅（マス）。
 * 有利な敵はこの幅だけ近く、不利な敵はこの幅だけ遠くに見て、向かう敵を選ぶ。0 なら相性を見ない
 */
export const MATCHUP_REACH: Readonly<Record<TraitLevel<'matchup'>, number>> = Object.freeze({ none: 0, m1: 1.5, m2: 3, m3: 4.5 });

/** 狙いの id の名前。狙いのない指示や、知らない id なら undefined */
export function aimLabel(id: string | undefined): string | undefined {
  return id !== undefined && Object.hasOwn(AIMS, id) ? AIMS[id as AimId].label : undefined;
}

/**
 * 狙いの点数の目安。勝ち条件・負け条件にどれだけ直結するかで付ける。
 * 型の基本の狙いは base。個性で足す狙いは、状況に応じて base の上下に付ける（勝敗に直結するときは decisive）
 */
export const AIM_SCORE = Object.freeze({
  /** 勝ち・負けに直結する（敵の本陣に無傷で着ける、自軍の本陣が今にも落ちる） */
  decisive: 100,
  /** 型の基本の狙い */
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
