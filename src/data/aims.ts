import type { UnitOrder } from '../core/commander';
import type { TraitLevel } from '../core/traits';

/**
 * 武将の狙い（何を目指すか）。武将は判断のたびに、狙いの候補に点数を付け、一番高い狙いを選ぶ。
 * どう向かうか（道の選び方・敵を見つけたときの反応）は、選んだ狙いの中で決める（見えている敵は個性「索敵」で決まる）。
 * 点数の基準は docs/decisions/0007-commander-aims.md、型をなくしたあとの狙いの候補は docs/decisions/0008-no-commander-types.md。
 */
export type AimId = 'defend' | 'support' | 'post' | 'raid' | 'objective' | 'attack' | 'favorable' | 'even' | 'halt' | 'assault' | 'lure';

export interface AimDefinition {
  id: AimId;
  /** 行動履歴に「狙い：…」と出す名前 */
  label: string;
}

export const AIMS: Readonly<Record<AimId, AimDefinition>> = Object.freeze({
  defend: { id: 'defend', label: '自軍の本陣を守る' },
  support: { id: 'support', label: '交戦中の味方を援護する' },
  post: { id: 'post', label: '持ち場を守る' },
  raid: { id: 'raid', label: '敵の本陣を目指す' },
  objective: { id: 'objective', label: '目標の地点へ向かう' },
  attack: { id: 'attack', label: '見えた敵を攻める' },
  favorable: { id: 'favorable', label: '相性の良い敵を攻める' },
  even: { id: 'even', label: '互角以上の敵を攻める' },
  halt: { id: 'halt', label: '敵が見えて止まる' },
  assault: { id: 'assault', label: '着いた地点から敵を攻める' },
  lure: { id: 'lure', label: '敵を誘い出す' },
});

/**
 * 同じ点数のときの狙いの優先順（前ほど優先）。作戦・個性で足す狙いを先に、部隊の基本の狙い（持ち場を守る・敵の本陣を目指す）を最後に置く。
 * 「自軍の本陣を守る」（守勢の部隊が迎え撃ちに出る）は先頭に置く。基本の狙いと同じ点数なので、この順で、援護・持ち場で待つより先に選ぶ（本陣を取られると負けるため）。
 * 攻勢の部隊の基本の狙いは、指示「目標」で、敵の本陣を目指す・目標の地点へ向かう（#148）のどちらかになる。目標の地点に着くまでは、個性「索敵時」の段階で、見えた敵を攻める・相性の良い敵を攻める・互角以上の敵を攻める・敵が見えて止まるを選ぶ（#157）。着いたあとは、個性「到達後」の段階で、着いた地点から敵を攻める・敵を誘い出すを選ぶ（#158）。
 * 狙い「時機を待つ」（個性「待ち」）は、個性とともに削除した（#142）
 */
export const AIM_PRIORITY: readonly AimId[] = Object.freeze(['defend', 'support', 'post', 'attack', 'favorable', 'even', 'halt', 'assault', 'lure', 'objective', 'raid']);

/**
 * 個性「迎撃」の段階ごとの、守勢の部隊が迎え撃ちに出る距離（見えている敵の、自分（部隊の中心）からの距離、マス。#135）。
 */
export const PROTECT_RANGE: Readonly<Record<TraitLevel<'protect'>, number>> = Object.freeze({ near: 2, normal: 3, early: 4 });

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
