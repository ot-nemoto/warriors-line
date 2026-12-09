/**
 * 部隊の個性。武将の型（全体としてどういう指針で動くか）とは別に、動き方の癖を段階で選ぶ。
 * どの型の部隊にも付けられ、その型で使わない個性は効かないだけ。
 * 段階から実際の値への変換は、戦闘コアの設定（GameConfig）か、個性を使う武将が持つ。
 */
export const TRAITS = {
  caution: {
    name: '慎重さ',
    description: '敵から引いている部隊が、どこまで離れたら引くのをやめるか。',
    levels: {
      low: { name: '低い', description: '敵が索敵範囲の外へ出たら、すぐに引くのをやめる。' },
      normal: { name: 'ふつう', description: '索敵範囲の外へ出ても、少し離れるまで引き続ける。' },
      high: { name: '高い', description: '索敵範囲の外へ出ても、大きく離れるまで引き続ける。' },
    },
    defaultLevel: 'normal',
  },
} as const;

export type TraitId = keyof typeof TRAITS;
export type TraitLevel<T extends TraitId = TraitId> = keyof (typeof TRAITS)[T]['levels'];
/** 部隊の個性（すべての個性の段階が決まっている） */
export type Traits = { [T in TraitId]: TraitLevel<T> };
/** 部隊の初期設定で指定する個性。指定しない個性は既定の段階になる */
export type TraitSetup = Partial<Traits>;

export const TRAIT_IDS = Object.keys(TRAITS) as TraitId[];

/** 指定のない個性を既定の段階で埋める */
export function resolveTraits(setup: TraitSetup | undefined): Traits {
  return Object.fromEntries(
    TRAIT_IDS.map((id) => [id, setup?.[id] ?? TRAITS[id].defaultLevel]),
  ) as Traits;
}

/** 個性の指定の問題点（存在しない個性・段階）。空なら OK */
export function traitErrors(setup: unknown): string[] {
  if (setup === undefined) return [];
  if (typeof setup !== 'object' || setup === null || Array.isArray(setup)) return ['個性の指定が不正'];
  const errors: string[] = [];
  for (const [id, level] of Object.entries(setup)) {
    if (!Object.hasOwn(TRAITS, id)) {
      errors.push(`存在しない個性: ${id}`);
    } else if (level !== undefined && (typeof level !== 'string' || !Object.hasOwn(TRAITS[id as TraitId].levels, level))) {
      errors.push(`存在しない個性の段階: ${id} (${String(level)})`);
    }
  }
  return errors;
}
