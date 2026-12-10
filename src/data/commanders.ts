import { nearestUnit, type BattlefieldView, type Commander, type UnitView } from '../core/commander';
import { EPS } from '../core/config';
import { dist } from '../core/geometry';
import { matchup } from '../core/matchup';
import type { TraitId, TraitLevel, Traits } from '../core/traits';
import type { Vec } from '../core/types';
import { AIM_SCORE, AIM_PRIORITY, chooseAim, MATCHUP_REACH, PROTECT_RANGE, SUPPORT_MATCHUP_WEIGHT, SUPPORT_REACH, type AimCandidate } from './aims';

/*
 * 武将は 1 人だけ（#100）。全部隊が同じ判断を使い、部隊の違いは個性だけで出す。
 * 基本の狙いは「敵の本陣を目指す」。個性で、ほかの狙いの候補を足したり、向かい方を変えたりする（docs/decisions/0008）。
 */

/**
 * 狙い「相性の良い敵を攻める」（個性「相性」）：距離から「ずらす幅 × 相性」を引いた見かけの距離が一番近い敵が、
 * 兵種の相性で有利な敵なら、その敵へまっすぐ向かう（有利な敵は近く、不利な敵は遠くに見る。同じなら先に並んでいる敵）。
 * 一番近く見える敵が有利でなければ選べず、本陣へ向かう（途中で道をふさぐ敵とは戦う）。相性を見ない段階と、敵がいないときも選べない
 */
function strikeFavoured(view: BattlefieldView): AimCandidate | undefined {
  const reach = MATCHUP_REACH[view.traits.matchup];
  if (reach <= 0) return undefined;
  let best: UnitView | undefined;
  let bestDistance = Infinity;
  for (const enemy of view.enemies) {
    const distance = dist(view.self.pos, enemy.pos) - reach * matchup(view.self.type, enemy.type);
    if (distance < bestDistance) {
      best = enemy;
      bestDistance = distance;
    }
  }
  if (!best || matchup(view.self.type, best.type) <= 0) return undefined;
  return { aim: 'matchup', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: best.id }, path: [best.pos], reaction: 'advance' } };
}

/**
 * 援護で見積もる、units の力。残兵の合計で、各部隊の残兵に、opponents との相性の平均に応じた倍率
 * （有利なら SUPPORT_MATCHUP_WEIGHT 倍、不利ならその逆数）を掛ける
 */
function supportPower(units: readonly UnitView[], opponents: readonly UnitView[]): number {
  let power = 0;
  for (const unit of units) {
    let edge = 0;
    for (const opponent of opponents) edge += matchup(unit.type, opponent.type);
    power += unit.strength * SUPPORT_MATCHUP_WEIGHT ** (edge / opponents.length);
  }
  return power;
}

/**
 * 狙い「劣勢な味方を援護する」（個性「援護」）：届く範囲にいる交戦中の味方のうち、一番劣勢な味方の周りの敵へ向かう。
 * 味方の周り（索敵範囲以内）の敵と味方（自分を除く）の力を比べ、敵の側が強ければ劣勢とみなす（劣勢の度合いは、力の比）。
 * 同じ度合いなら近い味方、それも同じなら先に並んでいる味方。向かう敵は、その味方の周りの敵のうち、自分に一番近い敵。
 * 援護しない段階のとき、自分が交戦中のとき（自分の戦いを離れられないため）、劣勢な味方がいないときは選べない
 */
function supportAlly(view: BattlefieldView): AimCandidate | undefined {
  const { self, sightRadius } = view;
  const reach = SUPPORT_REACH[view.traits.support];
  if (reach <= 0 || self.engaged) return undefined;
  let best: { foes: UnitView[]; ratio: number; distance: number } | undefined;
  for (const ally of view.allies) {
    const distance = dist(self.pos, ally.pos);
    if (!ally.engaged || distance > reach) continue;
    const foes = view.enemies.filter((enemy) => dist(ally.pos, enemy.pos) <= sightRadius);
    if (foes.length === 0) continue;
    const friends = view.allies.filter((other) => dist(ally.pos, other.pos) <= sightRadius);
    const ratio = supportPower(foes, friends) / supportPower(friends, foes);
    if (ratio <= 1) continue;
    if (!best || ratio > best.ratio || (ratio === best.ratio && distance < best.distance)) best = { foes, ratio, distance };
  }
  const target = best && nearestUnit(self.pos, best.foes);
  if (!target) return undefined;
  return { aim: 'support', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: target.id }, path: [target.pos], reaction: 'advance' } };
}

/**
 * 個性「守り」で足す、狙い「自軍の本陣を守る」：自軍の本陣から守る範囲以内にいる敵のうち、本陣に一番近い敵
 * （同じなら自分に近い敵、それも同じなら先に並んでいる敵）を、自分のほうが本陣に近い（間に入れる）なら止めに行く。
 * 点数は、敵が本陣に近いほど高い（範囲の端で base、本陣の中心で decisive）ので、ほかの狙いより先に選ぶ。
 * 戻らない段階のとき、自分が交戦中のとき（戦いを離れられないため）、範囲に敵がいないときは選べない。
 * 本陣に一番近い敵より自分が本陣から遠いときも選ばず、ほかの狙いに任せる（進む速さはどの部隊も同じなので、追っても間に入れない。
 * その外側の敵を止めに行くと、本陣の目の前の敵を放っておくことになるため。#99 のレビュー）
 */
function protectGoal(view: BattlefieldView): AimCandidate | undefined {
  const found = protectTarget(view, view.self, view.traits.protect);
  if (!found) return undefined;
  const range = PROTECT_RANGE[view.traits.protect];
  const score = AIM_SCORE.base + (AIM_SCORE.decisive - AIM_SCORE.base) * (1 - found.toGoal / range);
  return { aim: 'defend', score, order: { intent: { kind: 'attack', target: found.enemy.id }, path: [found.enemy.pos], reaction: 'advance' } };
}

/**
 * 守りの段階が level の部隊 unit が、守りで止めに戻る敵（protectGoal の決まり）。なければ undefined。
 * 味方の部隊についても同じ計算ができるように、部隊と段階を引数に取る（本陣への競争の担当を決めるときに使う。#105 のレビュー）
 */
function protectTarget(view: BattlefieldView, unit: UnitView, level: TraitLevel<'protect'>): { enemy: UnitView; toGoal: number } | undefined {
  const { ownGoal } = view;
  const range = PROTECT_RANGE[level];
  if (range <= 0 || unit.engaged) return undefined;
  const mine = dist(unit.pos, ownGoal);
  let best: { enemy: UnitView; toGoal: number; toSelf: number } | undefined;
  for (const enemy of view.enemies) {
    const toGoal = dist(enemy.pos, ownGoal);
    if (toGoal > range) continue;
    const toSelf = dist(unit.pos, enemy.pos);
    if (!best || toGoal < best.toGoal || (toGoal === best.toGoal && toSelf < best.toSelf)) best = { enemy, toGoal, toSelf };
  }
  return best && mine < best.toGoal ? best : undefined;
}

/**
 * 守りが「迎撃」の部隊が、向かってくる敵を止めに行っている間、競争の見積もりが逆になっても止めに行き続ける幅（マス）。
 * 部隊が動くたびに見積もりが少しずつ変わるので、ちょうど同じくらいのときに、止めに行くのと本陣へ向かうのを行ったり来たりしないため
 */
const INTERCEPT_KEEP = 1;

/**
 * 個性「守り」が「迎撃」の部隊の、狙い「自軍の本陣を守る」（本陣への競争の見積もり。#104）：
 * 自軍の本陣へ、味方の誰よりも先に着きそうな敵（走る敵）を、すれ違う前に止めに行く。
 * はじめ（#105）は押し通す部隊すべての基本の動きにしたが、効果がわずかだったので、付け外しして比べられる個性の段階にした（ユーザーが選んだ案 C）。
 * - 見積もりは距離で比べる（進む速さはどの部隊も同じ）。
 *   - 味方の側：敵の本陣へ向かっている部隊（交戦中でなく、持ち場が「本陣の前」でなく、時機を待っていない。自分を含む）のうち、
 *     敵の本陣へのまっすぐの道が空いている部隊（道から索敵範囲以内に、先の敵がいない）の、敵の本陣までの一番短い距離。
 *     道をふさがれた部隊は、本陣の前の守りなどに止められて先に着けないことが多いので数えない（#104 の診断で、数えると読みのある軍で勝ちが減った）。
 *     空いた道の部隊がいなければ、味方は着けないとみなす。
 *   - 敵の側：交戦中でない敵の、自軍の本陣までの距離（交戦中の敵は、もう誰かが止めている）。
 *     経路を進んでいて、自軍の本陣が向きの側（向きと、本陣への向きのなす角が 90 度未満）にある敵だけを数える
 *     （止まっている守りや待っている敵は、本陣へ向かってこない。#105 のレビュー）。
 *     自軍の本陣へのまっすぐの道の上（道から索敵範囲以内で、先）に味方（持ち場が「本陣の前」の部隊を除く）がいる敵は数えない
 *     （進む途中で味方と出会うため。数えると、開戦時はどの味方の道もふさがれているので、全部隊が敵へ向かってしまう。#105 のレビュー対応で分かった）。
 *     持ち場が「本陣の前」の部隊は、本陣の前で待つので、どの敵の道の上にもいるように見えるが、止めきれないことが多い（#104 の調査）ので除く。
 *     味方の誰かが止めに行っている敵は、道の上に味方がいても、見積もりが INTERCEPT_KEEP まで逆になっても、走る敵とみなす
 * - 止めに行けるのは、守りが「迎撃」の部隊（持ち場が「本陣の前」でなく、時機を待っておらず、交戦中でない。自分を含む）だけ。
 *   戦い方が「避ける」部隊も、「迎撃」を付ければ止めに行く（個性として付けたときだけ動くので、除く理由がない）。
 *   ただし、避ける部隊も、まっすぐの道を進むとみなして見積もる（端の道を進むことは見ない。0008 の「個性の段階にする」）。
 *   守る範囲（5 マス）の中の敵を止めに戻る部隊（protectGoal を選ぶ部隊）は、その敵で手がふさがるので、走る敵の担当にしない
 *   （担当にすると、その部隊は範囲の中の敵を選び、ほかの部隊は担当がいるとみなして、走る敵を誰も止めなくなる。#105 のレビュー）。
 *   走る敵を、自軍の本陣に近い順に、止めに行ける部隊へ 1 体ずつ割り当て、自分に割り当てられた敵を止めに行く（全員が戻ると攻める部隊がいなくなるため）。
 *   - すでに止めに行っている部隊は、その敵より自軍の本陣に近い（すれ違う前）間は、その敵の担当を続ける（担当が入れ替わって、行ったり来たりしないため。#105 のレビュー）
 *   - ほかの敵には、間に入れる（その敵より自軍の本陣に近い）部隊のうち、その敵に一番近い部隊を割り当てる。
 *     同じ距離なら id の順で先の部隊（どの部隊が計算しても、同じ割り当てになるように）。
 *     その部隊の、敵の本陣へのまっすぐの道の上の敵（道から索敵範囲以内で、先にいる敵）は割り当てない（進む途中で出会うので、反応「通り抜ける」に任せる）
 * 点数は基本の狙いと同じで、優先順が先頭なので、基本の狙い・援護・相性より先に選ぶ（本陣を取られると負けるため）。
 * 守りが「迎撃」でない部隊・持ち場が「本陣の前」の部隊・時機を待っている部隊・交戦中の部隊は選ばない
 */
function interceptRunner(view: BattlefieldView): AimCandidate | undefined {
  const { self, ownGoal, enemyGoal, sightRadius } = view;
  if (view.traits.protect !== 'intercept' || view.traits.post === 'base' || self.engaged || waitForCue(view)) return undefined;
  const current = view.currentIntent?.kind === 'attack' ? view.currentIntent.target : undefined;
  // 自分の今の様子は、view.self ではなく view の current* と traits で見る（武将を呼ぶ側が self に入れないこともあるため）
  const me: UnitView = { ...self, traits: view.traits, aim: view.currentAim, target: current };
  // 同じ距離のときに、どの部隊が計算しても同じ部隊を選ぶように、id の順に並べる（#105 のレビュー）
  const byId = (a: UnitView, b: UnitView) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const units = [me, ...view.allies.filter((ally) => !ally.engaged)].sort(byId);
  const marching = units.filter((unit) => unit.traits?.post !== 'base' && !stillWaiting(view, unit, unit.traits, unit.aim));
  const interceptors = marching.filter((unit) => unit.traits?.protect === 'intercept' && !protectTarget(view, unit, 'intercept'));
  const onRoad = (unit: UnitView, enemy: UnitView) => nearRoute(enemy.pos, unit.pos, [enemyGoal], sightRadius);
  const ours = Math.min(...marching.filter((unit) => !view.enemies.some((enemy) => onRoad(unit, enemy))).map((unit) => dist(unit.pos, enemyGoal)));
  const chasers = (enemy: UnitView) => interceptors.filter((unit) => unit.aim === 'defend' && unit.target === enemy.id);
  const toGoal = (enemy: UnitView) => dist(enemy.pos, ownGoal);
  const between = (unit: UnitView, enemy: UnitView) => dist(unit.pos, ownGoal) < toGoal(enemy);
  const guards = [me, ...view.allies].filter((unit) => unit.traits?.post !== 'base');
  const clear = (enemy: UnitView) => !guards.some((unit) => nearRoute(unit.pos, enemy.pos, [ownGoal], sightRadius));
  // 進んでいて、自軍の本陣の側を向いている敵だけを数える（止まっている守りや、待っている敵は、本陣へ向かってこない。#105 のレビュー）
  const approaching = (enemy: UnitView) =>
    enemy.moving !== false && Math.cos(enemy.heading) * (ownGoal.x - enemy.pos.x) + Math.sin(enemy.heading) * (ownGoal.y - enemy.pos.y) > 0;
  const runners = view.enemies
    .filter((enemy) => !enemy.engaged && approaching(enemy) && (chasers(enemy).length > 0 || clear(enemy)) && toGoal(enemy) < ours + (chasers(enemy).length > 0 ? INTERCEPT_KEEP : 0))
    .sort((a, b) => toGoal(a) - toGoal(b));
  const assigned = new Map<string, UnitView>();
  const busy = new Set<string>();
  for (const enemy of runners) {
    const keeper = nearestUnit(enemy.pos, chasers(enemy).filter((unit) => !busy.has(unit.id) && between(unit, enemy)));
    if (keeper) {
      assigned.set(keeper.id, enemy);
      busy.add(keeper.id);
    }
  }
  for (const enemy of runners) {
    if ([...assigned.values()].includes(enemy)) continue;
    const unit = nearestUnit(enemy.pos, interceptors.filter((unit) => !busy.has(unit.id) && between(unit, enemy) && !onRoad(unit, enemy)));
    if (unit) {
      assigned.set(unit.id, enemy);
      busy.add(unit.id);
    }
  }
  const target = assigned.get(self.id);
  if (!target) return undefined;
  return { aim: 'defend', score: AIM_SCORE.base, order: { intent: { kind: 'attack', target: target.id }, path: [target.pos], reaction: 'advance' } };
}

/** 読みのある、押し通す部隊が、ふさがれた道を避けるときに通る経由点の x の候補（戦場の幅を 1 マスずつ区切った中心） */
const PUSH_DETOUR_XS = Array.from({ length: 10 }, (_, i) => i + 0.5);
/**
 * 読みのある、押し通す部隊が選ぶ経由点の道の、まっすぐの道より長くてよい分（マス）。
 * 大きく回り込むと、敵の本陣に着くのが遅れ、本陣を目指す敵との競争に負ける（#101 の診断で、1.5 マスでは読みのない部隊より勝ちが減った）
 */
const PUSH_DETOUR_MAX_EXTRA = 0.5;
/** 押し通す部隊が、選んだ経由点を通り過ぎたとみなす、経由点の高さとの差 */
const PUSH_DETOUR_REACHED = 0.05;

/**
 * 個性「戦い方」が「押し通す」部隊の、狙い「敵の本陣を目指す」での向かい方：敵の本陣へ向かい、道をふさぐ敵とだけ戦う（反応「通り抜ける」）。
 * 横や後ろの敵には向かわない（本陣へ向かうほうが早いのに、寄り道しないため。#101）。
 * 個性「読み」があれば、読みの範囲の敵で本陣へのまっすぐの道がふさがれていないかを見る（避ける部隊と同じ routeBlocked）。
 * - 敵の本陣の周り（中心から索敵範囲以内）の敵は、どこから入っても避けられないので、道をふさぐ敵に数えない
 * - まっすぐの道が空いていれば、まっすぐ向かう（選んでいた経由点があっても）
 * - ふさがれていれば、選んでいた経由点が、まだ先にあり、ふさがれていなければ、そのまま進む
 * - そうでなければ、手前のふさぐ敵から順に、その高さで横にずらした経由点を通る道のうち、ふさがれていない一番短い道を探す
 *   （まっすぐの道より PUSH_DETOUR_MAX_EXTRA を超えて長い道は選ばない）。どの敵の高さでも見つからなければ、まっすぐ押し通す
 */
function rushGoal(view: BattlefieldView): AimCandidate['order'] {
  const { self, enemyGoal } = view;
  const direct: AimCandidate['order'] = { intent: { kind: 'goal' }, path: [enemyGoal], reaction: 'pass' };
  if (view.insightRange <= 0) return direct;
  const avoidable: BattlefieldView = { ...view, enemies: view.enemies.filter((enemy) => dist(enemy.pos, enemyGoal) > view.sightRadius) };
  if (!routeBlocked(avoidable, [enemyGoal])) return direct;
  const forward = Math.sign(enemyGoal.y - self.pos.y) || 1;
  const ahead = (point: Vec) => (point.y - self.pos.y) * forward > PUSH_DETOUR_REACHED;
  const detour = (point: Vec): AimCandidate['order'] => ({ intent: { kind: 'move', point }, path: [point, enemyGoal], reaction: 'pass' });
  const current = view.currentIntent;
  if (current?.kind === 'move' && view.currentAim === 'raid' && ahead(current.point) && !routeBlocked(avoidable, [current.point, enemyGoal])) {
    return detour(current.point);
  }
  const blockers = avoidable.enemies
    .filter((enemy) => {
      if (dist(self.pos, enemy.pos) > view.insightRange || !ahead(enemy.pos)) return false;
      const { distance, t } = segmentDistance(enemy.pos, self.pos, enemyGoal);
      return distance <= view.sightRadius && t > 0;
    })
    .sort((a, b) => dist(self.pos, a.pos) - dist(self.pos, b.pos));
  const limit = dist(self.pos, enemyGoal) + PUSH_DETOUR_MAX_EXTRA;
  for (const blocker of blockers) {
    let best: { point: Vec; length: number } | undefined;
    for (const x of PUSH_DETOUR_XS) {
      const point = { x, y: blocker.pos.y };
      const length = dist(self.pos, point) + dist(point, enemyGoal);
      if (length > limit || routeBlocked(avoidable, [point, enemyGoal])) continue;
      if (!best || length < best.length - EPS) best = { point, length };
    }
    if (best) return detour(best.point);
  }
  return direct;
}

/** 個性「待ち」の部隊が動き出す、敵との中心間の距離 */
const WAIT_ALERT_DISTANCE = 3;
/** 個性「待ち」の部隊が、きっかけがなくても動き出す開戦からの秒数（待つ部隊どうしでも戦いが始まるように） */
export const WAIT_PATIENCE = 30;

/**
 * 狙い「時機を待つ」（個性「待ち」）：味方の接敵か、敵の接近か、一定の時間がたつまでその場で待つ。
 * きっかけが起きたら選べない。一度ほかの狙いで動き出したら、きっかけ（接敵した味方や近づいた敵）が消えても待ちに戻らない
 */
function waitForCue(view: BattlefieldView): AimCandidate | undefined {
  if (!stillWaiting(view, view.self, view.traits, view.currentAim)) return undefined;
  return { aim: 'wait', score: AIM_SCORE.base, order: { intent: { kind: 'hold' }, path: [], reaction: 'hold' } };
}

/**
 * 部隊 unit（自分か味方）が、狙い「時機を待つ」で待ち続けるか。個性「待ち」があり、まだ動き出しておらず（狙いがないか「時機を待つ」）、
 * きっかけ（味方の接敵・敵の接近・一定の時間）が起きていなければ待つ。味方の部隊の判断を見積もるときにも使う（#105 のレビュー）
 */
function stillWaiting(view: BattlefieldView, unit: UnitView, traits: Partial<Traits> | undefined, aim: string | undefined): boolean {
  if (traits?.waiting !== 'cue') return false;
  if (aim !== undefined && aim !== 'wait') return false;
  const allyContacted = [view.self, ...view.allies].some((ally) => ally.contacted);
  const enemyNear = view.enemies.some((enemy) => dist(unit.pos, enemy.pos) <= WAIT_ALERT_DISTANCE);
  const waitedEnough = view.time >= WAIT_PATIENCE;
  return !(allyContacted || enemyNear || waitedEnough);
}

/** 避ける部隊（個性「戦い方」）が進む、戦場の端からの距離 */
const AVOID_LANE_MARGIN = 0.5;
/** 避ける部隊（個性「戦い方」）が回り込み先を選ぶとき、敵を数える進路からの距離 */
const AVOID_THREAT_DISTANCE = 3;
/** 避ける部隊（個性「戦い方」）が回り込み先を変えるのに必要な、敵の数の差 */
const AVOID_SWITCH_MARGIN = 2;
/** 避ける部隊（個性「戦い方」）が曲がり角に着いたとみなす、曲がり角の高さとの差 */
const AVOID_TURN_TOLERANCE = 0.05;
/** 避ける部隊（個性「戦い方」）が「引く」をやめて突っ込む、敵の本陣の中心からの距離 */
const AVOID_PUSH_DISTANCE = 2.5;

/** 読みのある、避ける部隊が、反対の端へ移るときに横切る高さを探す刻み */
const AVOID_CROSS_STEP = 0.5;
/** 読みのある、避ける部隊が、移る先の端に着いたとみなす、端の x との差 */
const AVOID_CROSS_REACHED = 0.1;

/** 点 p から線分 a–b までの距離と、線分の上での位置（0 が a、1 が b） */
function segmentDistance(p: Vec, a: Vec, b: Vec): { distance: number; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2 : 0;
  const clamped = Math.min(Math.max(t, 0), 1);
  return { distance: dist(p, { x: a.x + dx * clamped, y: a.y + dy * clamped }), t };
}

/** from から route の地点を順にたどる道から、point が width 以内にあるか。最初の区間では、from より後ろ（t <= 0）は数えない */
function nearRoute(point: Vec, from: Vec, route: readonly Vec[], width: number): boolean {
  let start = from;
  for (const [i, to] of route.entries()) {
    const { distance, t } = segmentDistance(point, start, to);
    if (distance <= width && (i > 0 || t > 0)) return true;
    start = to;
  }
  return false;
}

/**
 * 自分の位置から route の地点を順にたどる道が、詰まりそうか。
 * 読みの範囲の中に見えている敵のうち、道から索敵範囲以内にいる敵がいれば詰まりそうとみなす
 * （そこを通ると敵を見つけて引くことになるため）。最初の区間では、自分より後ろの敵は数えない。
 */
function routeBlocked(view: BattlefieldView, route: readonly Vec[]): boolean {
  const { self, insightRange, sightRadius } = view;
  const seen = view.enemies.filter((enemy) => dist(self.pos, enemy.pos) <= insightRange);
  return seen.some((enemy) => nearRoute(enemy.pos, self.pos, route, sightRadius));
}

/**
 * 反対の端 lanePoint へ移る道。今の高さから自陣の側へ刻みながら、横切って端に着き、端を進む道が
 * 詰まりそうでない高さを探す（下がるほど遠回りになるので、一番高いところを選ぶ）。見つからなければ undefined
 */
function crossingRoute(view: BattlefieldView, lanePoint: Vec): Vec[] | undefined {
  for (let y = Math.min(view.self.pos.y, lanePoint.y); y >= AVOID_CROSS_STEP - EPS; y -= AVOID_CROSS_STEP) {
    const route = [{ x: lanePoint.x, y }, lanePoint];
    if (!routeBlocked(view, route)) return route;
  }
  return undefined;
}

/**
 * 個性「戦い方」が「避ける」部隊の、狙い「敵の本陣を目指す」での向かい方：戦場の端のうち敵の少ない側を進み、横から敵の本陣へ回り込む。
 * 個性「読み」があれば、通り道の先をふさぐ敵を見て、待ったり反対の端へ移ったりする
 */
function raidAlongEdge(view: BattlefieldView): AimCandidate['order'] {
  const { self, enemyGoal, fieldSize } = view;
  // 本陣の手前（自軍の側）で、端から本陣へ曲がる地点
  const forward = enemyGoal.y > fieldSize / 2 ? 1 : -1;
  const turnY = enemyGoal.y - forward * 1.5;
  // 追い越した敵は数えない（前方の敵だけが進路をふさぐ）
  const ahead = view.enemies.filter((enemy) => (enemy.pos.y - self.pos.y) * forward > 0);
  const lanes = [AVOID_LANE_MARGIN, fieldSize - AVOID_LANE_MARGIN].map((x) => ({
    point: { x, y: turnY },
    threat: ahead.filter((enemy) => Math.abs(enemy.pos.x - x) <= AVOID_THREAT_DISTANCE).length,
  }));
  const nearer = Math.abs(self.pos.x - lanes[0].point.x) <= Math.abs(self.pos.x - lanes[1].point.x) ? lanes[0] : lanes[1];
  // 待っている間（個性「読み」で hold を出したあと）は、いる位置に近い端を、進んでいた端とみなす
  // （hold の指示には端が入っていないので、端を選び直すと、待つつもりが端を変えてしまうため。#82）
  // 個性「待ち」の hold（狙いが「時機を待つ」）は、まだ端を選んでいないので、ここには含めない（#102 のレビュー）
  // 向かっている地点（読みで反対の端へ移る途中に待つときは、hold にも移る先の地点が入っている）
  const intent = view.currentIntent;
  const target = intent?.kind === 'move' || intent?.kind === 'hold' ? intent.point : undefined;
  const current = target
    ? lanes.find((lane) => lane.point.x === target.x)
    : intent?.kind === 'hold' && view.currentAim === 'raid' ? nearer : undefined;
  const other = (lane: (typeof lanes)[number]) => (lane === lanes[0] ? lanes[1] : lanes[0]);
  // 一度選んだ側は、反対側の敵が目立って少なくならない限り変えない（行ったり来たりしないため）
  let lane = current ?? (nearer.threat <= other(nearer).threat ? nearer : other(nearer));
  // 曲がり角の高さまで来たら、本陣へ向かう最後の区間なので端を選び直さない
  const pastTurn = (self.pos.y - turnY) * forward >= -AVOID_TURN_TOLERANCE;
  // 読みで反対の端へ移っている途中（向かう地点が、端の上の、曲がり角でない地点で、まだ端に着いていない）か。
  // 着いたかは端の x で見る（判断の合間に横切る地点を通り過ぎても、着いたとみなせるように）
  const crossing = view.insightRange > 0 && current !== undefined && target !== undefined &&
    target.y !== current.point.y && Math.abs(self.pos.x - target.x) > AVOID_CROSS_REACHED;
  // 移っている途中は、敵の数で端を変えない（横切り終える前に端が変わると、その場で止まるため）
  if (!(current && pastTurn) && !crossing && lane.threat >= other(lane).threat + AVOID_SWITCH_MARGIN) lane = other(lane);
  const pushing = dist(self.pos, enemyGoal) <= AVOID_PUSH_DISTANCE;
  // 個性「読み」: 読みの範囲に見えている敵で、今の端への道と、反対の端へ移る道を比べる（#87）。
  // 本陣の近くで突っ込むときと、曲がり角を過ぎて本陣へ向かう最後の区間（ほかに道がない）では使わない
  if (view.insightRange > 0 && !pushing && !pastTurn) {
    // 移っている途中は、元の端へ戻る道とは比べない（比べると、移る先と元の端の間を行ったり来たりするため）。
    // 横切る道が詰まりそうになったら、慎重さが低い部隊は押し通し（出会った敵は「引く」の反応で避ける）、
    // ほかはその場で待つ（押し通すと、引く向きと横切る向きが引っ張り合い、その場で回りやすいため。#87）
    // 待つときも、移る先の地点を hold に残す（次の判断で、移る先の端を忘れて元の端へ戻らないように）
    if (crossing && target) {
      const route = [target, lane.point];
      if (view.traits.caution !== 'low' && routeBlocked(view, route)) return { intent: { kind: 'hold', point: target }, path: [], reaction: 'retreat' };
      return { intent: { kind: 'move', point: target }, path: [...route, enemyGoal], reaction: 'retreat' };
    }
    if (routeBlocked(view, [lane.point])) {
      const detour = crossingRoute(view, other(lane).point);
      if (!detour) return { intent: { kind: 'hold' }, path: [], reaction: 'retreat' };
      return { intent: { kind: 'move', point: detour[0] }, path: [...detour, enemyGoal], reaction: 'retreat' };
    }
  }
  return { intent: { kind: 'move', point: lane.point }, path: [lane.point, enemyGoal], reaction: pushing ? 'advance' : 'retreat' };
}

/** 持ち場が「本陣の前」の部隊（個性「持ち場」）が迎え撃つ、自軍の本陣の中心からの距離 */
const POST_RADIUS = 3;
/** 持ち場が「本陣の前」の部隊が待つ、自軍の本陣の中心からの距離 */
const POST_DISTANCE = 2;
/** 持ち場の戻り先を丸める単位（同じ指示が小さな誤差で揺れないようにする） */
const POST_ROUNDING = 0.01;

/** 狙い「持ち場を守る」（個性「持ち場」が「本陣の前」）での向かい方：本陣の近くにとどまり、本陣に近づいた敵だけを迎え撃つ */
function holdPost(view: BattlefieldView): AimCandidate['order'] {
  const { self, ownGoal } = view;
  const intruder = nearestUnit(self.pos, view.enemies.filter((enemy) => dist(enemy.pos, ownGoal) <= POST_RADIUS));
  if (intruder) return { intent: { kind: 'attack', target: intruder.id }, path: [intruder.pos], reaction: 'advance' };
  const distance = dist(self.pos, ownGoal);
  // 戻り先は丸めてあるので、丸めの誤差の分だけ遠くても着いたとみなす
  if (distance <= POST_DISTANCE + POST_ROUNDING) return { intent: { kind: 'hold' }, path: [], reaction: 'hold' };
  // 本陣へ向かう線の上で、本陣から POST_DISTANCE の地点まで戻る
  const round = (value: number) => Math.round(value / POST_ROUNDING) * POST_ROUNDING;
  const ratio = POST_DISTANCE / distance;
  const post = {
    x: round(ownGoal.x + (self.pos.x - ownGoal.x) * ratio),
    y: round(ownGoal.y + (self.pos.y - ownGoal.y) * ratio),
  };
  return { intent: { kind: 'move', point: post }, path: [post], reaction: 'hold' };
}

/**
 * 部隊の基本の狙い。個性「持ち場」が「本陣の前」なら「持ち場を守る」、それ以外は「敵の本陣を目指す」
 * （個性「戦い方」が「避ける」なら端から回り込み、「押し通す」ならまっすぐ向かう）
 */
function baseAim(view: BattlefieldView): AimCandidate {
  if (view.traits.post === 'base') return { aim: 'post', score: AIM_SCORE.base, order: holdPost(view) };
  return { aim: 'raid', score: AIM_SCORE.base, order: view.traits.stance === 'avoid' ? raidAlongEdge(view) : rushGoal(view) };
}

/**
 * 武将：全部隊が同じ判断を使う。狙いの候補（個性で足すものを含む）に点数を付け、一番高い狙いを選ぶ。
 * 同じ点数なら AIM_PRIORITY の順（守り → 待ち → 援護 → 相性 → 基本の狙い）
 */
const general: Commander = {
  id: 'general',
  name: '武将',
  description: '敵の本陣を目指す。部隊の動き方は、部隊の個性で決まる。',
  aims: AIM_PRIORITY,
  decide: (view) => chooseAim([protectGoal(view), interceptRunner(view), waitForCue(view), supportAlly(view), strikeFavoured(view), baseAim(view)], AIM_PRIORITY),
};

/** 全部隊に付ける武将の id */
export const GENERAL_ID = general.id;

export const COMMANDERS: Readonly<Record<string, Commander>> = Object.freeze({
  [general.id]: general,
});

/**
 * 個性 id が、この個性の組み合わせの部隊の動きに効くか（画面の注記に使う）。
 * - 持ち場が「本陣の前」の部隊は、戦い方を使わない（本陣の前にとどまる）
 * - 読みは、持ち場が「前へ出る」部隊で効く（避ける部隊は端の道、押し通す部隊は空いた道を選ぶ。#101）
 * - 慎重さは、戦い方が「避ける」部隊だけで効く（敵から引くのは避ける部隊だけ）
 */
export function traitInEffect(traits: Traits, id: TraitId): boolean {
  const holdsPost = traits.post === 'base';
  if (id === 'stance') return !holdsPost;
  if (id === 'insight') return !holdsPost;
  if (id === 'caution') return !holdsPost && traits.stance === 'avoid';
  return true;
}

/** 盤面の駒に付ける印。動き方の目立つ個性（持ち場・待ち・戦い方）を 1 文字で示す。どれもなければ undefined */
export function traitMark(traits: Traits): string | undefined {
  if (traits.post === 'base') return '陣';
  if (traits.waiting === 'cue') return '待';
  if (traits.stance === 'avoid') return '避';
  return undefined;
}
