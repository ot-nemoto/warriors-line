/**
 * 部隊の個性。部隊の動き方は、個性の段階の組み合わせだけで決まる（武将の型はなくした。#100）。
 * どの部隊にも付けられる。部隊の作戦によって効かない個性がある（作戦が「攻勢」なら迎撃、「守勢」なら指示・索敵時は効かない。指示が「忠実」なら、索敵時は目標の地点に着くまで効かない。src/data/commanders.ts の traitInEffect）。
 * 動きの決まりを見本・テストで固めた個性だけを置く。相性・戦い方・待ち・慎重さは、決まりを固めていないので削除した（#142。docs/decisions/0016）。交戦（前の名前は目標）も #151 でいったん削除した（docs/decisions/0017）。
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
  sight: defineTrait({
    name: '索敵',
    description: '武将がどこまで戦場を見渡せるか（索敵範囲）。武将は、索敵範囲で見えている敵に対してだけ考えて動く（援護・迎撃で向かう敵を選び、道をふさぐ敵を避けて進む道を決める）。見えている敵がいなければ、基本の動き（正面・迂回なら敵の本陣を目指す（指示「目標」の地点があれば経由する）、守備なら本陣の前で待つ）をする。敵の本陣へ向かう部隊は、本陣へのまっすぐの道がふさがれていれば、少しの回り道で空いた道を選ぶ（大きく回り込むなら、まっすぐ押し通す）。',
    levels: {
      r1: { name: '至近', description: 'すぐ近くの敵だけが見える。' },
      r2: { name: '近距離', description: '少し先の敵まで見える。' },
      r3: { name: '中距離', description: 'もう少し先の敵まで見える。' },
      r4: { name: '遠距離', description: '戦場の半分近く先の敵まで見える。' },
      r5: { name: '超遠距離', description: '戦場の半分くらい先の敵まで見える。' },
    },
    defaultLevel: 'r2',
  }),
  support: defineTrait({
    name: '援護',
    description: '交戦中の味方のうち、どの戦いを先に助けに行くか。味方の戦いを、残兵・相性・受けるダメージから「どちらが先に倒れるか」で見積もり、自分が着くまでの時間と比べる。助けに行くのは、味方が倒れる前と戦いが終わる前に着けて、加わると意味がある戦いだけ（味方が負けそうな戦いは、自分が加われば味方より先に敵を倒しきれるときだけ）。すでに援護に向かっている味方のうち、自分より早く着く味方も、着く時刻から加わるとみなして数える。味方の様子は遠くても分かるが、味方の相手の敵は、自分の索敵範囲で見えている敵だけを数える。向かう敵は、味方に一番ダメージを与えている敵。役割が「正面」「迂回」の部隊は、自軍の本陣へ向かう敵（誰とも戦わずに、今の向きのまま進むと本陣に入り、その道に止める味方がいない、見えている敵）も、本陣に着く前に追いつけるなら助ける戦いに数える（すでに援護で向かっている味方が自分より早く着くなら任せる）。自分が交戦中のときは行かない。',
    levels: {
      near: { name: '近く', description: '自分が一番早く着ける戦いを助ける。' },
      danger: { name: '一番危険', description: '自軍の本陣が一番危ない戦いを助ける。味方が倒れるまでの時間と、そのあと敵が自軍の本陣まで進む時間を足して、一番短い戦い（本陣へ向かう敵は、本陣に着くまでの時間）。味方が負けそうな戦いがなければ、近い戦いを助ける。' },
      efficient: { name: '一番効率', description: '自分が加わると、敵を倒しきるまでが一番縮む戦いを助ける（兵種の相性、敵の横や後ろから当たれるか、着くまでの時間で変わる）。本陣へ向かう敵は、自分が行かなければ誰も倒さないので先にする（本陣へ向かう敵どうしでは、倒しきるのが早い敵）。' },
    },
    defaultLevel: 'danger',
  }),
  protect: defineTrait({
    name: '迎撃',
    description: '役割が「守備」「予備」「待ち伏せ」の部隊が、いつ迎え撃ちに出るか（予備・待ち伏せは、攻めに出るまで。待ち伏せは、本陣の前の範囲に見えた敵には、この距離によらず攻めかかる）。置いた位置（持ち場）で待ち（敵が見えていなければ前を向く）、索敵範囲で敵が見えたら、その敵（一番近い敵）の方へ向きだけを先に変えておく。見えている敵が、段階ごとの距離まで自分に近づいたら、その敵（一番近い敵）を迎え撃ちに出る。役割が「正面」「迂回」の部隊には効かない（正面・迂回の部隊が本陣へ向かう敵を止めに戻るかは、個性「援護」で決まる）。',
    levels: {
      near: { name: '慎重', description: '自分のすぐ近く（2 マス）まで引きつけてから迎え撃つ。' },
      normal: { name: '標準', description: '自分に近づいてきた敵（3 マス）を迎え撃つ。' },
      early: { name: '積極', description: '自分から 4 マスに入ってきた敵から、早めに迎え撃つ。' },
    },
    defaultLevel: 'normal',
  }),
  orders: defineTrait({
    name: '指示',
    description: '役割が「正面」「迂回」の部隊が、指示「目標」の地点に着くまで、指示にどこまで従うか（索敵範囲で敵が見えたときに、地点へ進み続けるか、目の前の敵に対処するか。対処のしかたは、個性「索敵時」で決める）。地点に着いたあとは、指示によらず索敵時に従う。役割が「守備」の部隊と、索敵時が「直進」の部隊には効かない。',
    levels: {
      faithful: { name: '忠実', description: '索敵範囲に何がいても、目標の地点へ進む（道をふさぐ敵とだけ戦う）。地点に着いたあとは、索敵時に従う。目標が本陣・すり抜けなら、本陣に着くまで敵に構わない。' },
      disregard: { name: '軽視', description: '索敵範囲に敵が入ったら、目標の地点へ向かう途中でも、目の前の敵に対処する（索敵時に従う）。対処する敵がいなくなれば、目標へ戻る。' },
    },
    defaultLevel: 'faithful',
  }),
  onSight: defineTrait({
    name: '索敵時',
    description: '役割が「正面」「迂回」の部隊が、索敵範囲で敵が見えたときにどうするか。指示が「軽視」なら、いつでも効く。「忠実」なら、目標の地点に着いたあとから効く（目標が本陣・すり抜けなら効かない）。敵を倒すか、敵が見えなくなったら、目標へ戻る。向かう敵は、一度決めたら、見えなくなるか倒れるまで追い続け、動いている敵へは、敵が今の向きのまま進むと見て、先に着ける地点へ向かう。役割が「守備」の部隊には効かない（持ち場を守る）。',
    levels: {
      proceed: { name: '直進', description: '見えた敵には向かわず、目標（地点があれば地点、そのあと敵の本陣）へ進む。道をふさぐ敵とだけ戦う。' },
      attack: { name: '突撃', description: '見えている敵のうち、一番近い敵へ向かう。' },
      favorable: { name: '有利攻', description: '見えている敵のうち、相性で有利な一番近い敵へ向かう。' },
      even: { name: '互角攻', description: '見えている敵のうち、相性で不利でない（有利か互角の）一番近い敵へ向かう。' },
      lure: { name: '誘引', description: '持ち場で待つ敵へ、4・3・2 マスの地点で少しずつ止まりながら近づき、敵が出てきたら、敵の方を向いたまま後退して引き出してから戦う。出てこなければ攻め、敵が離れていけば追って攻める。倒したら次の敵を誘い出し、待つ敵も、迎え撃ちに出てこちらへ向かってくる敵も見えなければ、目標へ進む。' },
      stop: { name: '静観', description: '見えている敵がいるあいだは、その場で止まり、一番近い敵の方を向いておく。' },
    },
    defaultLevel: 'proceed',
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
