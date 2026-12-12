/**
 * 部隊の個性。部隊の動き方は、個性の段階の組み合わせだけで決まる（武将の型はなくした。#100）。
 * どの部隊にも付けられる。部隊の作戦や、ほかの個性との組み合わせで効かない個性がある（作戦が「守勢」なら戦い方は効かない、など。src/data/commanders.ts の traitInEffect）。
 * 段階から実際の値への変換は、戦闘コアの設定（GameConfig）か、個性を使う武将が持つ。
 */

export interface TraitLevelDefinition {
  name: string;
  description: string;
}

interface TraitDefinition<L extends string> {
  name: string;
  description: string;
  levels: Readonly<Record<L, TraitLevelDefinition>>;
  /** 指定しないときの段階。個性を付けないときの動きになる段階にする */
  defaultLevel: NoInfer<L>;
}

/** 個性を定義する。既定の段階が段階の一覧にないと、型の検査でエラーになる */
function defineTrait<const L extends string>(definition: TraitDefinition<L>): Readonly<TraitDefinition<L>> {
  return Object.freeze({ ...definition, levels: Object.freeze({ ...definition.levels }) });
}

export const TRAITS = Object.freeze({
  stance: defineTrait({
    name: '戦い方',
    description: '敵の本陣へ向かう途中で敵に会ったとき、戦って押し通すか、避けて回り込むか。',
    levels: {
      push: { name: '押し通す', description: '敵の本陣へまっすぐ向かう。進む先をふさぐ敵とは戦い、横や後ろの敵には向かわない。' },
      avoid: { name: '避ける', description: '戦場の左右の端のうち敵の少ない側を進み、横から敵の本陣へ回り込む。本陣の近くまでは、敵を見つけると引いて戦いを避ける。' },
    },
    defaultLevel: 'push',
  }),
  waiting: defineTrait({
    name: '待ち',
    description: '開戦からすぐに動くか、きっかけまでその場で待つか。',
    levels: {
      none: { name: 'なし', description: '開戦からすぐに動く。' },
      cue: { name: 'あり', description: '味方のだれかが接敵するか、見えている敵が 3 マスまで近づくまでその場で待つ（索敵範囲が 3 マスより狭いときは、索敵範囲に入るまで）。どちらも起きなくても、開戦から 30 秒たったら動き出す。一度動き出したら待ちに戻らない。' },
    },
    defaultLevel: 'none',
  }),
  caution: defineTrait({
    name: '慎重さ',
    description: '敵から引いている部隊が、どこまで離れたら引くのをやめるか。索敵範囲の敵を見て反対の端へ移っている途中に、通り道が詰まりそうになったら、押し通すか待つか。敵から引くのは、戦い方が「避ける」部隊。',
    levels: {
      low: { name: '低い', description: '敵が反応する距離の外へ出たら、すぐに引くのをやめる。移っている途中は押し通す。' },
      normal: { name: 'ふつう', description: '反応する距離の外へ出ても、少し離れるまで引き続ける。移っている途中は、その場で待つ。' },
      high: { name: '高い', description: '反応する距離の外へ出ても、大きく離れるまで引き続ける。移っている途中は、その場で待つ。' },
    },
    defaultLevel: 'normal',
  }),
  sight: defineTrait({
    name: '索敵',
    description: '武将がどこまで戦場を見渡せるか（索敵範囲）。武将は、索敵範囲で見えている敵に対してだけ考えて動く（相性・援護・迎撃で向かう敵を選び、道をふさぐ敵を避けて進む道を決める）。見えている敵がいなければ、基本の動き（攻勢なら敵の本陣を目指す、守勢なら本陣の前で待つ）をする。避ける部隊は、範囲の中の敵で、今の道と反対の端へ移る道を比べ、進む・移る・待つを決める。押し通す部隊は、本陣へのまっすぐの道がふさがれていれば、少しの回り道で空いた道を選ぶ（大きく回り込むなら、まっすぐ押し通す）。',
    levels: {
      r1: { name: '至近', description: 'すぐ近くの敵だけが見える。' },
      r2: { name: '近距離', description: '少し先の敵まで見える。' },
      r3: { name: '中距離', description: 'もう少し先の敵まで見える。' },
      r4: { name: '遠距離', description: '戦場の半分近く先の敵まで見える。' },
      r5: { name: '超遠距離', description: '戦場の半分くらい先の敵まで見える。' },
    },
    defaultLevel: 'r2',
  }),
  matchup: defineTrait({
    name: '相性',
    description: '兵種の相性（槍は騎馬に、騎馬は弓に、弓は槍に強い）で有利な敵を、どこまで遠くから狙いに行くか。有利な敵は近くに、不利な敵は遠くに見て、一番近く見える敵が有利なら、その敵へ向かう。そうでなければ敵の本陣へ向かう。途中で道をふさぐ敵とは、相性にかかわらず戦う。',
    levels: {
      none: { name: 'なし', description: '相性を見ない。有利な敵を狙いに行かない。' },
      m1: { name: '1', description: '有利な敵が、ほかの敵より少し遠いだけなら、狙いに行く。' },
      m2: { name: '2', description: '有利な敵が、ほかの敵よりいくらか遠くても、狙いに行く。' },
      m3: { name: '3', description: '有利な敵が、ほかの敵よりかなり遠くても、狙いに行く。' },
    },
    defaultLevel: 'none',
  }),
  support: defineTrait({
    name: '援護',
    description: '交戦中の味方を助けに行くか。味方の戦いを、残兵・相性・受けるダメージから「どちらが先に倒れるか」で見積もり、自分が着くまでの時間と比べて決める。味方の様子は遠くても分かるが、味方の相手の敵は、自分の索敵範囲で見えている敵だけを数える。救援が要る味方が何部隊もいれば、守勢の味方、倒れるまでが短い味方の順に助ける。向かう敵は、味方に一番ダメージを与えている敵。自分が交戦中のときは行かない。',
    levels: {
      none: { name: 'なし', description: '助けに行かない。' },
      rescue: { name: '救援', description: 'このままでは味方が先に倒れ（抜かれ）、自分が間に合い、自分が加われば味方より先に敵を倒しきれるときだけ助けに行く。' },
      reinforce: { name: '加勢', description: '救援に加えて、抜かれそうにない味方にも、戦いが終わる前に着けるなら加わって、早く敵を倒す。' },
    },
    defaultLevel: 'none',
  }),
  protect: defineTrait({
    name: '迎撃',
    description: '作戦が「守勢」の部隊が、いつ迎え撃ちに出るか。自軍の本陣から 2 マスの地点で待ち、索敵範囲で敵が見えたら、その敵（一番近い敵）の方へ向きだけを先に変えておく。見えている敵が、段階ごとの距離まで自分に近づいたら、その敵（一番近い敵）を迎え撃ちに出る。作戦が「攻勢」の部隊には効かない（止めに戻らない）。',
    levels: {
      near: { name: '慎重', description: '自分のすぐ近く（2 マス）まで引きつけてから迎え撃つ。' },
      normal: { name: '標準', description: '自分に近づいてきた敵（3 マス）を迎え撃つ。' },
      early: { name: '積極', description: '自分から 4 マスに入ってきた敵から、早めに迎え撃つ。' },
    },
    defaultLevel: 'normal',
  }),
});

export type TraitId = keyof typeof TRAITS;
/** 個性 T の段階 */
export type TraitLevel<T extends TraitId> = (typeof TRAITS)[T] extends Readonly<TraitDefinition<infer L>> ? L : never;
/** 部隊の個性（すべての個性の段階が決まっている）。武将には読み取り専用で渡す */
export type Traits = Readonly<{ [T in TraitId]: TraitLevel<T> }>;
/** 部隊の初期設定で指定する個性。指定しない個性は既定の段階になる */
export type TraitSetup = Partial<Traits>;

export const TRAIT_IDS = Object.freeze(Object.keys(TRAITS) as TraitId[]);

/** 個性 id の段階の一覧（定義の順） */
export function traitLevels<T extends TraitId>(id: T): TraitLevel<T>[] {
  return Object.keys(TRAITS[id].levels) as TraitLevel<T>[];
}

/** 個性 id の段階 level の名前と説明 */
export function traitLevelInfo<T extends TraitId>(id: T, level: TraitLevel<T>): TraitLevelDefinition {
  return (TRAITS[id].levels as Readonly<Record<TraitLevel<T>, TraitLevelDefinition>>)[level];
}

/**
 * 指定のない個性を既定の段階で埋める。指定は自前のプロパティだけを見る（検証の traitErrors と同じ）。
 * 返す値は凍結してあり、武将が書き換えても部隊の個性は変わらない。
 */
export function resolveTraits(setup: TraitSetup | undefined): Traits {
  const own = (id: TraitId) => (setup !== undefined && Object.hasOwn(setup, id) ? setup[id] : undefined);
  return Object.freeze(Object.fromEntries(
    TRAIT_IDS.map((id) => [id, own(id) ?? TRAITS[id].defaultLevel]),
  )) as Traits;
}

/** 部隊 unitId の個性の指定の問題点（存在しない個性・段階）。空なら OK */
export function traitErrors(setup: unknown, unitId: string): string[] {
  if (setup === undefined) return [];
  if (typeof setup !== 'object' || setup === null || Array.isArray(setup)) return [`個性の指定が不正: ${unitId}`];
  const errors: string[] = [];
  for (const [id, level] of Object.entries(setup)) {
    if (!Object.hasOwn(TRAITS, id)) {
      errors.push(`存在しない個性: ${unitId} (${id})`);
    } else if (level !== undefined && (typeof level !== 'string' || !Object.hasOwn(TRAITS[id as TraitId].levels, level))) {
      errors.push(`存在しない個性の段階: ${unitId} (${id}: ${String(level)})`);
    }
  }
  return errors;
}
