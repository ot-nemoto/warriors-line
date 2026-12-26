import { battlefieldViewFor, combatRulesOf, sameIntent, type Commander, type OrderIntent, type UnitView } from './commander';
import { EPS, makeConfig, type GameConfig } from './config';
import {
  AMBUSH_CLEAR, AMBUSH_LIMIT, AMBUSH_OBJECTIVE, AMBUSH_WAIT, OBJECTIVE_REACH, objectivePoint, RESERVE_OBJECTIVE, RESERVE_WAIT, resolveObjective, resolveOperation, type Objective, type Operation,
} from './operations';
import { resolveTraits, type Traits } from './traits';
import { add, dist, headingOf, initialHeading, len, maxFractionOutsideCircle, scale, stepToward, sub } from './geometry';
import type {
  ArmySetup,
  BattleResult,
  BattleRipple,
  BattleSetup,
  EndReason,
  Frame,
  MarchStart,
  MarchWait,
  MarchWaypoint,
  Reaction,
  Side,
  UnitType,
  Vec,
  Winner,
} from './types';
import { matchup } from './matchup';
import { validateArmy } from './validate';

/** attacker が defender に与える減りの倍率 */
export function matchupMultiplier(attacker: UnitType, defender: UnitType, cfg: GameConfig): number {
  const result = matchup(attacker, defender);
  return result > 0 ? cfg.advantageMultiplier : result < 0 ? 1 / cfg.advantageMultiplier : 1;
}

/** 角度別ダメージで、正面とみなす角度の上限と、背面とみなす角度の下限（ラジアン。#167） */
export const FRONT_ARC_MAX = Math.PI / 4;
export const REAR_ARC_MIN = (3 * Math.PI) / 4;

/**
 * 攻撃を受ける部隊（defender）から見て、攻撃する部隊が attackerPos にいるときの、角度別ダメージの倍率。
 * 角度は defender の向きと、defender から攻撃する部隊への向きの差（0〜π）。向きは陣営ごとの盤面で求める（headingOf。0003）
 */
export function angleMultiplier(defender: { pos: Vec; heading: number; side: Side }, attackerPos: Vec, cfg: GameConfig): number {
  const toward = headingOf(sub(attackerPos, defender.pos), defender.side);
  const diff = toward - defender.heading;
  const angle = Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff)));
  if (angle <= FRONT_ARC_MAX + EPS) return 1;
  if (angle >= REAR_ARC_MIN - EPS) return cfg.angleDamage.rear;
  return cfg.angleDamage.side;
}

export type BattleEvent =
  | { time: number; kind: 'contact'; a: string; b: string }
  | { time: number; kind: 'destroyed'; unit: string }
  | { time: number; kind: 'reactStart'; unit: string; target: string; reaction: Reaction; source?: 'ripple' }
  | { time: number; kind: 'reactEnd'; unit: string; target: string; why: 'destroyed' | 'lost' }
  | { time: number; kind: 'goal'; unit: string }
  /**
   * 予備の部隊（#216）か、待ち伏せの部隊（#221）が攻めに出た。ambush は待ち伏せの部隊だけに付け、
   * 攻めが止んだので反撃に出た（counter）か、待ち伏せの部隊がどれも戦わないまま時間がたった（limit）か
   */
  | { time: number; kind: 'sortie'; unit: string; ambush?: 'counter' | 'limit' }
  | { time: number; kind: 'order'; unit: string; aim?: string; intent: OrderIntent; reaction: Reaction };

export type MarchEvent = { time: number; unit: string } & (
  | { kind: 'arrive' | 'depart'; waypointIndex: number }
  | { kind: 'wait'; waypointIndex: number; position: Vec; wait: MarchWait; fixed: boolean }
  | { kind: 'interrupt'; target: string; reaction: Reaction; source?: 'ripple' }
);

interface UnitState {
  id: string;
  side: Side;
  type: UnitType;
  pos: Vec;
  /** 置いた位置（シミュレーション内の座標）。守備の部隊の持ち場（#206） */
  post: Vec;
  heading: number;
  strength: number;
  alive: boolean;
  destroyedAt?: number;
  alertUntil: number;
  warnings: Map<UnitState, number>;
  path: MarchWaypoint[];
  marchStart?: MarchStart;
  resumeAt: number;
  /** 次に向かう矢印の点の番号（path.length なら矢印を消化済み＝待機） */
  pathIdx: number;
  reaction: Reaction;
  target: UnitState | null;
  targetFromRipple: boolean;
  detour: { blocker: UnitState; direction: 1 | -1 } | null;
  /** 部隊の個性（指定のない個性は既定の段階） */
  traits: Traits;
  /** 部隊の作戦（指定がなければ攻勢）。予備と待ち伏せは、攻めに出るまで守勢、出たあとは攻勢（#216・#221） */
  operation: Exclude<Operation, 'reserve' | 'ambush'>;
  /** まだ攻めに出ていない予備の部隊か（#216） */
  reserve: boolean;
  /** まだ攻めに出ていない待ち伏せの部隊か（#221） */
  ambush: boolean;
  /** 部隊の目標（指定がなければ本陣） */
  objective: Objective;
  /** 目標の地点に一度でも着いたか（武将の判断のときに確かめる） */
  objectiveReached: boolean;
  /** 割り当てた武将。いれば path と reaction を武将が決める */
  commander?: Commander;
  orderIntent?: OrderIntent;
  /** 武将が選んだ狙い */
  orderAim?: string;
}

interface RippleSignal {
  center: Vec;
  startedAt: number;
  enemies: Record<Side, UnitState>;
  notified: Set<UnitState>;
}

interface Move {
  unit: UnitState;
  delta: Vec;
  remaining: number;
}

interface MovementSegment {
  start: Vec;
  delta: Vec;
  distance: number;
}

export interface SimulationState {
  time: number;
  steps: number;
  finished: boolean;
  result: Omit<BattleResult, 'frames'> | null;
}

const qualify = (side: Side, id: string) => `${side === 'player' ? 'P' : 'E'}:${id}`;

export class Simulation {
  readonly cfg: GameConfig;
  /** 部隊の状態。座標は盤面の中心を原点にした値（toInner）。盤面の座標は frames で受け取る */
  readonly units: UnitState[] = [];
  readonly events: BattleEvent[] = [];
  readonly marchEvents: MarchEvent[] = [];
  readonly frames: Frame[] = [];
  steps = 0;
  finished = false;
  result: Omit<BattleResult, 'frames'> | null = null;
  /** 接敵の開始ステップ（キー：両部隊の内部ID） */
  private contactStart = new Map<string, number>();
  private readonly contacted = new Set<string>();
  /** 予備のいる軍で、攻勢の部隊がいなくなり、残った部隊のだれにも敵が見えなくなった時刻（#216） */
  private readonly quietSince: Partial<Record<Side, number>> = {};
  /** 待ち伏せの部隊が一度戦ったあと、その近くに敵がいなくなった時刻（#221） */
  private readonly clearSince: Partial<Record<Side, number>> = {};
  private readonly waypointArrivals = new Map<string, Map<string, number>>();
  private readonly arrivalTargets = new Map<string, Set<string>>();
  private readonly marchingTo = new Map<UnitState, number>();
  private readonly loggedWait = new Map<UnitState, { waypointIndex: number; kind: MarchWait['kind'] | 'fixed' }>();
  private ripples: RippleSignal[] = [];
  private readonly stepMovement = new Map<UnitState, MovementSegment[]>();
  /** このステップの開始時に動こうとした部隊の、開始位置と予定の移動。敵どうしの押し合いを処理順によらず決めるのに使う */
  private readonly stepPlan = new Map<UnitState, { start: Vec; delta: Vec }>();
  /** このステップの移動を計画したときの向き。1 ステップで変えられる向きは、ここから数える */
  private readonly stepHeading = new Map<UnitState, number>();
  private readonly goals: Record<Side, Vec>;
  private readonly commanders: Readonly<Record<string, Commander>>;
  /** 武将の付いた部隊。経路の行動履歴（marchEvents）は開戦前の経路の頂点を指すので、これらの部隊では残さない */
  private readonly commanded = new Set<string>();

  constructor(setup: BattleSetup, cfg: GameConfig = makeConfig(), commanders: Readonly<Record<string, Commander>> = {}) {
    this.cfg = cfg;
    this.commanders = commanders;
    const half = cfg.fieldSize / 2;
    this.goals = { player: { x: 0, y: -half }, enemy: { x: 0, y: half } };
    this.addArmy(setup.player, 'player');
    this.addArmy(setup.enemy, 'enemy');
    for (const unit of this.units) {
      if (!unit.path.length) continue;
      for (const condition of [unit.marchStart, ...unit.path.slice(0, -1).map((point) => point.next)]) {
        if (condition?.kind !== 'arrival') continue;
        const ally = qualify(unit.side, condition.allyId);
        let targets = this.arrivalTargets.get(ally);
        if (!targets) this.arrivalTargets.set(ally, targets = new Set());
        targets.add(condition.waypointId);
      }
    }
    this.recordFrame();
  }

  get time(): number {
    return this.steps * this.cfg.dt;
  }

  private addArmy(army: ArmySetup, side: Side): void {
    const errors = validateArmy(army, side, this.cfg, this.commanders);
    if (errors.length) throw new Error(`${side} の設定が不正です:\n${errors.join('\n')}`);
    for (const unit of army.units) {
      const commander = unit.commanderId === undefined ? undefined : this.commanders[unit.commanderId];
      const id = qualify(side, unit.id);
      const role = resolveOperation(unit.operation);
      if (commander) this.commanded.add(id);
      // 武将の付いた部隊は、開戦時（最初のステップ）の判断で経路と反応が決まる。
      const path = commander ? [] : unit.path.map((point) => ({ ...point, ...this.toInner(point) }));
      const pos = this.toInner(unit.pos);
      this.units.push({
        id,
        side,
        type: unit.type,
        pos,
        post: { ...pos },
        heading: initialHeading(pos, path, side),
        strength: this.cfg.unitStrength,
        alive: true,
        alertUntil: 0,
        warnings: new Map(),
        path,
        marchStart: commander ? undefined : unit.marchStart && { ...unit.marchStart },
        resumeAt: 0,
        pathIdx: 0,
        reaction: unit.reaction,
        target: null,
        targetFromRipple: false,
        detour: null,
        traits: resolveTraits(unit.traits),
        operation: role === 'reserve' || role === 'ambush' ? 'defense' : role,
        reserve: role === 'reserve',
        ambush: role === 'ambush',
        objective: resolveObjective(unit.objective),
        objectiveReached: false,
        ...(commander && { commander }),
      });
    }
  }

  /**
   * 盤面の座標（左下が原点）を、シミュレーション内の座標（盤面の中心が原点）に変える。
   * 中心を原点にすると、上下反転が y の符号の反転だけになる。浮動小数点の計算は符号について対称なので、
   * 上下反転した対戦で、両軍の計算が丸めまで含めて正確に対称になる。
   */
  private toInner(p: Vec): Vec {
    const half = this.cfg.fieldSize / 2;
    return { x: p.x - half, y: p.y - half };
  }

  /** シミュレーション内の座標を、盤面の座標に戻す（出力用） */
  private toOuter(p: Vec): Vec {
    const half = this.cfg.fieldSize / 2;
    return { x: p.x + half, y: p.y + half };
  }

  /**
   * 武将が見る座標。武将は、どちらの軍でも自軍の本陣が下（y = 0）にあるように盤面を見る。
   * 敵側は y の符号を反転してから盤面の座標に直すので、上下反転した部隊には同じ数値が渡る。
   */
  private toCommander(p: Vec, side: Side): Vec {
    const half = this.cfg.fieldSize / 2;
    return { x: p.x + half, y: (side === 'player' ? p.y : -p.y) + half };
  }

  private fromCommander(p: Vec, side: Side): Vec {
    const half = this.cfg.fieldSize / 2;
    const y = p.y - half;
    return { x: p.x - half, y: side === 'player' ? y : -y };
  }

  private alive(side?: Side): UnitState[] {
    return this.units.filter((u) => u.alive && (side === undefined || u.side === side));
  }

  /**
   * 部隊が、反応する距離で見つけた敵に反応して経路を離れているか。
   * 通り抜ける部隊は、道をふさぐ敵を見つけても経路を進み続けるので、離れていない
   */
  private chasing(u: UnitState): boolean {
    return Boolean(u.target) && u.reaction !== 'pass' && !this.backstepping(u);
  }

  /** 後退の指示で、まだ下がる先へ動いている部隊か（#163）。向きを変えずに、遅い速さで動く */
  private backstepping(u: UnitState): boolean {
    return u.orderIntent?.kind === 'backstep' && u.pathIdx < u.path.length;
  }

  private inContact(a: UnitState, b: UnitState): boolean {
    return dist(a.pos, b.pos) <= this.cfg.unitDiameter + EPS;
  }

  private engagedEnemies(u: UnitState): UnitState[] {
    return this.units.filter((e) => e.alive && e.side !== u.side && this.inContact(u, e));
  }

  /** 1 ステップ進める */
  step(): void {
    if (this.finished) return;
    this.stepMovement.clear();
    const cfg = this.cfg;
    const dt = cfg.dt;
    const t = this.time;
    const eventCount = this.events.length;

    // 1. 接敵の判定
    const engaged = new Map<UnitState, UnitState[]>();
    for (const u of this.alive()) engaged.set(u, this.engagedEnemies(u));
    const liveKeys = new Set<string>();
    for (const [u, es] of engaged) {
      for (const e of es) {
        if (u.side !== 'player') continue;
        const key = `${u.id}|${e.id}`;
        liveKeys.add(key);
        if (!this.contactStart.has(key)) {
          this.contactStart.set(key, this.steps);
          this.contacted.add(u.id);
          this.contacted.add(e.id);
          this.events.push({ time: t, kind: 'contact', a: u.id, b: e.id });
          if (cfg.battleRippleRadius > EPS && cfg.battleRippleSpeed > EPS) {
            this.ripples.push({
              center: scale(add(u.pos, e.pos), 0.5),
              startedAt: t,
              enemies: { player: e, enemy: u },
              notified: new Set(),
            });
          }
        }
      }
    }
    for (const key of [...this.contactStart.keys()]) if (!liveKeys.has(key)) this.contactStart.delete(key);

    // 2. 旋回と戦闘（正面を向いている部隊だけが攻撃し、ダメージは同時に反映する。受ける側の向きで角度別の倍率がかかる。#167）
    const damage = new Map<UnitState, number>();
    // 角度別ダメージは、このステップで回る前の向きで決める（処理順で、回ったあとの向きを読む部隊が出ないように。PR #169 のレビュー）
    const headingBeforeTurn = new Map<UnitState, number>();
    for (const [u] of engaged) headingBeforeTurn.set(u, u.heading);
    for (const [u, es] of engaged) {
      if (es.length === 0) continue;
      const target = this.pickCombatTarget(u, es);
      if (this.turnTowardEnemy(u, target)) continue;
      const targets = cfg.damageMode === 'single' ? [target] : es;
      // 'split' では、与えるダメージを接敵中の敵で等分する（受ける側は、囲んだ敵の全員の分を受ける。#211）
      const share = cfg.damageMode === 'split' ? targets.length : 1;
      for (const e of targets) {
        const d = cfg.baseDamagePerSec * matchupMultiplier(u.type, e.type, cfg) * angleMultiplier({ pos: e.pos, side: e.side, heading: headingBeforeTurn.get(e)! }, u.pos, cfg) * dt / share;
        damage.set(e, (damage.get(e) ?? 0) + d);
      }
    }
    for (const [u, d] of damage) {
      u.strength -= d;
      if (u.strength <= EPS) {
        u.strength = 0;
        u.alive = false;
        u.destroyedAt = t + dt;
        this.events.push({ time: t + dt, kind: 'destroyed', unit: u.id });
      }
    }

    // 待っている部隊と後退する部隊が、武将の決めた敵の方へ、向きだけを変える（交戦中の部隊は、上で相手の方へ回る。#135・#163）
    for (const [u, es] of engaged) if (es.length === 0) this.turnWhileHolding(u);

    // 3. 全滅の判定
    const pAlive = this.alive('player').length;
    const eAlive = this.alive('enemy').length;
    if (pAlive === 0 || eAlive === 0) {
      this.steps++;
      this.recordFrame();
      const winner: Winner = pAlive === eAlive ? 'draw' : pAlive > 0 ? 'player' : 'enemy';
      return this.finish(winner, 'annihilation');
    }

    this.releaseReserves(t);
    this.releaseAmbush(t);

    // 4. 武将の判断（一定の間隔と、接敵・撃破が起きたステップ）
    const decisionSteps = Math.max(1, Math.round(cfg.commanderDecisionInterval / dt));
    if (this.steps % decisionSteps === 0 || this.events.length > eventCount) this.commandUnits(t);

    // 5. 発見と反応
    for (const u of this.alive()) this.updateReaction(u, t);

    // 6. 部隊の移動
    const arrived = this.moveUnits(t + dt);

    // 7. 本陣到達の判定
    this.steps++;
    this.recordFrame();
    const reached: Record<Side, boolean> = { player: false, enemy: false };
    for (const u of this.alive()) {
      if (arrived.has(u) || this.atGoal(u)) {
        reached[u.side] = true;
        // 本陣判定が先に成立しても、その移動で踏んだ頂点は履歴に残す。
        const waypoint = u.path[u.pathIdx];
        if (arrived.has(u) && !this.chasing(u) && waypoint && dist(u.pos, waypoint) <= EPS && !this.marchWait(u, t)) {
          this.logMarch({ time: this.time, kind: 'arrive', unit: u.id, waypointIndex: u.pathIdx });
        }
        this.events.push({ time: this.time, kind: 'goal', unit: u.id });
      }
    }
    if (reached.player || reached.enemy) {
      const winner: Winner = reached.player && reached.enemy ? 'draw' : reached.player ? 'player' : 'enemy';
      return this.finish(winner, 'goal');
    }

    // 8. 制限時間
    if (this.time >= cfg.timeLimit - EPS) {
      const r = this.remaining();
      const diff = r.player - r.enemy;
      const winner: Winner = Math.abs(diff) < 1e-6 ? 'draw' : diff > 0 ? 'player' : 'enemy';
      this.finish(winner, 'timeout');
    }
  }

  private logMarch(event: MarchEvent): void {
    if (!this.commanded.has(event.unit)) this.marchEvents.push(event);
  }

  /** viewer の軍の武将が見る部隊の様子 */
  private unitView(u: UnitState, viewer: Side): UnitView {
    return {
      id: u.id,
      side: u.side,
      type: u.type,
      pos: this.toCommander(u.pos, viewer),
      heading: viewer === 'player' ? u.heading : -u.heading,
      strength: u.strength,
      engaged: this.engagedEnemies(u).length > 0,
      contacted: this.contacted.has(u.id),
      moving: u.pathIdx < u.path.length,
      // 武将が自軍の部隊の動きを合わせられるように、味方の部隊にだけ個性・作戦と今の指示を見せる（#104）
      ...(u.side === viewer && {
        traits: u.traits,
        operation: u.operation,
        ...(u.orderAim !== undefined && { aim: u.orderAim }),
        ...(u.orderIntent?.kind === 'attack' && { target: u.orderIntent.target }),
      }),
    };
  }

  /**
   * 予備の部隊を攻めに出す（#216。docs/decisions/0035-reserve.md）。
   * 戦闘の始めに攻勢の部隊がいた軍で、その部隊が全部倒れ、残った部隊のだれの索敵範囲にも敵がいないまま RESERVE_WAIT 秒たったら、
   * 残った予備の部隊が全員、攻勢・すり抜けに変わる。出来事に残すので、同じステップで武将が判断し直す
   */
  private releaseReserves(t: number): void {
    for (const side of ['player', 'enemy'] as const) {
      const own = this.alive(side);
      if (!own.some((u) => u.reserve) || !this.units.some((u) => u.side === side && u.operation === 'offense')) continue;
      const foes = this.alive(side === 'player' ? 'enemy' : 'player');
      const quiet = own.every((u) => u.operation !== 'offense' &&
        foes.every((e) => dist(u.pos, e.pos) > this.cfg.sightRange[u.traits.sight] + EPS));
      if (!quiet) {
        delete this.quietSince[side];
        continue;
      }
      const since = this.quietSince[side] ??= t;
      if (t - since < RESERVE_WAIT - EPS) continue;
      for (const u of own) {
        if (!u.reserve) continue;
        u.reserve = false;
        u.operation = 'offense';
        u.objective = RESERVE_OBJECTIVE;
        this.events.push({ time: t, kind: 'sortie', unit: u.id });
      }
    }
  }

  /**
   * 待ち伏せの部隊を攻めに出す（#221。docs/decisions/0036-ambush.md）。残った待ち伏せの部隊が全員、攻勢・本陣に変わる。
   * - 待ち伏せの部隊のどれかが一度でも戦ったあと、残った待ち伏せの部隊のどれからも AMBUSH_CLEAR マス以内に敵がいないまま AMBUSH_WAIT 秒たったとき
   * - 待ち伏せの部隊がどれも戦わないまま AMBUSH_LIMIT 秒たったとき（攻めてこない敵を、制限時間まで待ち続けないため）
   * 出来事に残すので、同じステップで武将が判断し直す
   */
  private releaseAmbush(t: number): void {
    for (const side of ['player', 'enemy'] as const) {
      const waiting = this.alive(side).filter((u) => u.ambush);
      if (waiting.length === 0) continue;
      // ほかの役割の味方が離れた所で戦っているだけでは、待つのをやめない（PR #222 のレビュー）。倒れた部隊も、戦った部隊として数える
      const fought = this.units.some((u) => u.side === side && u.ambush && this.contacted.has(u.id));
      const foes = this.alive(side === 'player' ? 'enemy' : 'player');
      if (fought) {
        if (waiting.some((u) => foes.some((e) => dist(u.pos, e.pos) <= AMBUSH_CLEAR + EPS))) {
          delete this.clearSince[side];
          continue;
        }
        const since = this.clearSince[side] ??= t;
        if (t - since < AMBUSH_WAIT - EPS) continue;
      } else if (t < AMBUSH_LIMIT - EPS) continue;
      for (const u of waiting) {
        u.ambush = false;
        u.operation = 'offense';
        u.objective = AMBUSH_OBJECTIVE;
        this.events.push({ time: t, kind: 'sortie', unit: u.id, ambush: fought ? 'counter' : 'limit' });
      }
    }
  }

  /** 武将の付いた部隊の指示を決め直す。全員が同じ時点の戦場の様子を見て決める */
  private commandUnits(t: number): void {
    const units = this.alive();
    if (!units.some((u) => u.commander)) return;
    const views = {
      player: units.map((u) => this.unitView(u, 'player')),
      enemy: units.map((u) => this.unitView(u, 'enemy')),
    };
    const context = { time: t, fieldSize: this.cfg.fieldSize, reactionRadius: this.cfg.reactionRadius };
    const combat = combatRulesOf(this.cfg);
    const goals = {
      player: { player: this.toCommander(this.goals.player, 'player'), enemy: this.toCommander(this.goals.enemy, 'player') },
      enemy: { player: this.toCommander(this.goals.player, 'enemy'), enemy: this.toCommander(this.goals.enemy, 'enemy') },
    };
    // 目標の地点に着いたかを、判断の前に確かめる（一度着いたら、そのあとは敵の本陣へ向かう。#148）
    units.forEach((u, i) => {
      if (u.objectiveReached || !u.commander) return;
      // goals の外側は見る軍、内側はどちらの軍の本陣か。部隊にとっての敵の本陣は、相手の軍の本陣（#149 のレビュー）
      const point = objectivePoint(u.objective, goals[u.side][u.side === 'player' ? 'enemy' : 'player'], this.cfg.fieldSize);
      if (point && dist(views[u.side][i].pos, point) <= OBJECTIVE_REACH + EPS) u.objectiveReached = true;
    });
    const orders = units.map((u, i) => u.commander?.decide(
      battlefieldViewFor(views[u.side][i], views[u.side], {
        ...context, goals: goals[u.side], currentIntent: u.orderIntent, currentAim: u.orderAim, traits: u.traits, operation: u.operation, ambush: u.ambush,
        post: this.toCommander(u.post, u.side),
        objective: u.objective, objectiveReached: u.objectiveReached, sightRange: this.cfg.sightRange[u.traits.sight], combat,
      }),
    ));
    units.forEach((u, i) => {
      const order = orders[i];
      if (!order) return;
      const changed = u.reaction !== order.reaction || u.orderAim !== order.aim || !sameIntent(u.orderIntent, order.intent);
      const path = order.path.map((point) => this.fromCommander(point, u.side));
      const samePath = path.length === u.path.length &&
        path.every((point, j) => point.x === u.path[j].x && point.y === u.path[j].y);
      // 経路が同じなら、指示（intent）や狙い（aim）や反応だけが変わっても、経路をどこまで進んだかを保つ。
      if (!samePath) {
        u.path = path;
        u.pathIdx = 0;
        u.resumeAt = 0;
      }
      if (changed) {
        const intent = (order.intent.kind === 'move' || order.intent.kind === 'hold' || order.intent.kind === 'backstep') && order.intent.point
          ? {
            ...order.intent,
            point: this.toOuter(this.fromCommander(order.intent.point, u.side)),
            ...(order.intent.watch && { watch: { ...order.intent.watch, at: this.toOuter(this.fromCommander(order.intent.watch.at, u.side)) } }),
          }
          : order.intent;
        this.events.push({ time: t, kind: 'order', unit: u.id, ...(order.aim !== undefined && { aim: order.aim }), intent, reaction: order.reaction });
      }
      u.reaction = order.reaction;
      u.orderIntent = order.intent;
      u.orderAim = order.aim;
    });
  }

  /** 単一攻撃の対象・交戦時の向き：最も早く接敵した敵、同時なら処理順が先の敵 */
  private pickCombatTarget(u: UnitState, es: UnitState[]): UnitState {
    let best = es[0];
    let bestStart = this.contactStartOf(u, best);
    for (const e of es.slice(1)) {
      const s = this.contactStartOf(u, e);
      if (s < bestStart) {
        best = e;
        bestStart = s;
      }
    }
    return best;
  }

  /** このステップに旋回した部隊は、次のステップから攻撃できる。 */
  private turnTowardEnemy(unit: UnitState, target: UnitState): boolean {
    const direction = sub(target.pos, unit.pos);
    if (len(direction) <= EPS) return false;
    const heading = headingOf(direction, unit.side);
    const turn = this.turnAngle(unit, heading);
    if (Math.abs(turn) <= EPS) return false;

    const maxTurn = this.cfg.combatTurnSpeed * this.cfg.dt;
    unit.heading = Math.abs(turn) <= maxTurn + EPS ? heading : unit.heading + Math.sign(turn) * maxTurn;
    return true;
  }

  /**
   * 待つ指示（hold）に向く敵（face）があれば、その場にとどまったまま、その敵の方へ移動と同じ速さで回る。
   * 向く敵がなく、前を向く指定（front）があれば、前（自軍の本陣から敵の本陣へ向かう縦の向き）へ回る（#206）。
   * 経路が残っている部隊（まだ動いている部隊）は回さない。後退の指示（backstep）なら、下がりながら向く敵か前の方へ回る（下がり終えて、反応で動くときは回さない。#163）
   */
  private turnWhileHolding(unit: UnitState): void {
    const intent = unit.orderIntent;
    if (!unit.alive || intent === undefined) return;
    // 後退する部隊は、下がる途中と、下がり終えて反応で動いていないあいだ、向く敵の方へ回る（#163）。
    // 下がり終えて反応で敵を追う・敵から引くときは、移動の向きへ回る（ここで回すと、移動の旋回と打ち消し合って動けなくなる。PR #164 のレビュー）
    const holding = intent.kind === 'hold' && (intent.face !== undefined || intent.front) && unit.pathIdx >= unit.path.length;
    const backstep = intent.kind === 'backstep' && (this.backstepping(unit) || !this.chasing(unit));
    if (!holding && !backstep) return;
    let direction: Vec;
    if (intent.face !== undefined) {
      const target = this.units.find((other) => other.id === intent.face && other.alive);
      if (!target) return;
      direction = sub(target.pos, unit.pos);
    } else if (intent.front) {
      // 前：自軍の本陣から敵の本陣へ向かう縦の向き（#206）
      const enemySide: Side = unit.side === 'player' ? 'enemy' : 'player';
      direction = { x: 0, y: Math.sign(this.goals[enemySide].y - this.goals[unit.side].y) };
    } else {
      return;
    }
    if (len(direction) <= EPS) return;
    const heading = headingOf(direction, unit.side);
    const turn = this.turnAngle(unit, heading);
    const maxTurn = this.maxMoveTurn();
    unit.heading = Math.abs(turn) <= maxTurn + EPS ? heading : unit.heading + Math.sign(turn) * maxTurn;
  }

  /** 移動の向きを変えるとき、1 ステップで回れる角度 */
  private maxMoveTurn(): number {
    return this.cfg.moveTurnSpeed * this.cfg.dt;
  }

  /** 今の向きから heading まで回る角度（-π〜π） */
  private turnAngle(unit: UnitState, heading: number): number {
    const difference = heading - unit.heading;
    return Math.atan2(Math.sin(difference), Math.cos(difference));
  }

  /** delta の向きへ進むには、このステップで回り切れないほど向きを変える必要があるか */
  private needsTurn(unit: UnitState, delta: Vec): boolean {
    if (this.backstepping(unit)) return false;
    return Math.abs(this.turnAngle(unit, headingOf(delta, unit.side))) > this.maxMoveTurn() + EPS;
  }

  /**
   * このステップの計画時の向きから見て、delta の向きが 1 ステップで回れる角度を超えるか。
   * 1 ステップの中で経由点を何度か越えても、向きの変化が積み重ならないよう、計画時の向きと比べる。
   */
  private turnsTooFarThisStep(unit: UnitState, delta: Vec): boolean {
    if (this.backstepping(unit)) return false;
    const start = this.stepHeading.get(unit) ?? unit.heading;
    const difference = headingOf(delta, unit.side) - start;
    return Math.abs(Math.atan2(Math.sin(difference), Math.cos(difference))) > this.maxMoveTurn() + EPS;
  }

  /**
   * 移動の向きへ旋回する。このステップで回り切れなければ、その場で 1 ステップ分だけ回り、true を返す（このステップは進まない）。
   * 回り切れる小さな向きの変化は、進むときに向きを合わせる（moveUnit）。
   */
  private turnBeforeMove(unit: UnitState, delta: Vec): boolean {
    if (!this.needsTurn(unit, delta)) return false;
    unit.heading += Math.sign(this.turnAngle(unit, headingOf(delta, unit.side))) * this.maxMoveTurn();
    return true;
  }

  private contactStartOf(a: UnitState, b: UnitState): number {
    const key = a.side === 'player' ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
    return this.contactStart.get(key) ?? Number.MAX_SAFE_INTEGER;
  }

  private updateReaction(u: UnitState, t: number, checkRipples = true): void {
    const sight = this.cfg.reactionRadius + EPS;
    const previous = u.target;
    // 通り抜ける部隊は、経路をふさぐ敵（と接触している敵）にだけ向かう。道から外れた敵は見失ったものとして経路へ戻る
    const passing = u.reaction === 'pass';
    const reacts = (enemy: UnitState) => !passing || this.inContact(u, enemy) || this.blocksPath(u, enemy);
    if (previous?.alive && dist(u.pos, previous.pos) <= sight && reacts(previous)) return;
    const routeHasPriority = u.targetFromRipple && Boolean(this.nextPathPoint(u, t));
    if (previous?.alive && u.targetFromRipple && u.reaction === 'advance' && !routeHasPriority) return;

    // 同距離なら処理順が先の敵を選ぶ
    let target: UnitState | null = null;
    let bestDistance = Infinity;
    for (const enemy of this.units) {
      if (!enemy.alive || enemy.side === u.side) continue;
      const distance = dist(u.pos, enemy.pos);
      if (distance <= sight && distance < bestDistance && reacts(enemy)) {
        target = enemy;
        bestDistance = distance;
      }
    }

    // 引く部隊は、反応する距離で見つけた敵が距離の外へ出ても、距離の中にほかの敵がおらず、まだ下がれるなら、
    // 反応する距離＋余裕の距離までは引き続ける（境目で見つける・見失うを繰り返し、そのたびに反転しないため。#77）
    if (!target && previous && this.keepsRetreating(u, previous, sight)) target = previous;

    let fromRipple = false;
    if (checkRipples && !passing && !target && u.warnings.size > 0 && !this.nextPathPoint(u, t)) {
      if (u.targetFromRipple && previous?.alive && (u.warnings.get(previous) ?? 0) > t + EPS) {
        target = previous;
      } else {
        for (const [enemy, until] of u.warnings) {
          if (!enemy.alive || until <= t + EPS) continue;
          const distance = dist(u.pos, enemy.pos);
          if (distance < bestDistance) {
            target = enemy;
            bestDistance = distance;
          }
        }
      }
      fromRipple = target !== null;
    }

    u.targetFromRipple = fromRipple;
    if (target === previous) return;
    if (previous) {
      const why = previous.alive ? 'lost' : 'destroyed';
      this.events.push({ time: t, kind: 'reactEnd', unit: u.id, target: previous.id, why });
    }
    u.target = target;
    u.detour = null;
    if (target) {
      this.events.push({
        time: t, kind: 'reactStart', unit: u.id, target: target.id, reaction: u.reaction,
        ...(fromRipple && { source: 'ripple' }),
      });
      if (!previous && u.pathIdx < u.path.length && this.chasing(u)) {
        this.marchingTo.delete(u);
        this.logMarch({
          time: t, kind: 'interrupt', unit: u.id, target: target.id, reaction: u.reaction,
          ...(fromRipple && { source: 'ripple' }),
        });
      }
    }
  }

  /**
   * 敵 enemy が、部隊 u の経路の進む先をふさぐか：今いる位置から経路の次の点までの線分の、進む先（線分の始点より前）にいて、
   * 線分からの距離が部隊の直径以下（そのまま進むと接触する）なら、ふさぐとみなす
   */
  private blocksPath(u: UnitState, enemy: UnitState): boolean {
    const point = u.path[u.pathIdx];
    if (!point) return false;
    const toward = sub(point, u.pos);
    const length2 = toward.x * toward.x + toward.y * toward.y;
    if (length2 <= EPS * EPS) return false;
    const rel = sub(enemy.pos, u.pos);
    const t = (rel.x * toward.x + rel.y * toward.y) / length2;
    if (t <= 0) return false;
    const along = Math.min(t, 1);
    return dist(enemy.pos, add(u.pos, scale(toward, along))) <= this.cfg.unitDiameter + EPS;
  }

  /** 引く部隊が、反応する距離の外へ出た敵 target から、まだ引き続けるか */
  private keepsRetreating(u: UnitState, target: UnitState, sight: number): boolean {
    if (u.reaction !== 'retreat' || u.targetFromRipple || !target.alive) return false;
    if (dist(u.pos, target.pos) > sight + this.cfg.retreatReleaseMargin) return false;
    // 下がれないなら、とどまらずに見失う（範囲の外の敵を狙ったまま動けなくならないため）
    const away = sub(u.pos, target.pos);
    const distance = len(away);
    return distance > EPS && this.allowedFraction(u, scale(away, this.cfg.speed * this.cfg.dt / distance)) > EPS;
  }

  private movement(u: UnitState, step: number, time: number): Vec | null {
    // 通り抜ける部隊は、道をふさぐ敵を見つけても経路から外れずに進む（ふさぐ敵とはそのまま接触して戦う。追って横へそれないため）
    if (u.target && this.chasing(u)) {
      if (u.reaction === 'hold') return null;
      const delta = sub(u.target.pos, u.pos);
      const distance = len(delta);
      if (distance <= EPS) return null;
      if (u.reaction === 'retreat') return scale(delta, -step / distance);
      // 後退する敵は、このステップのうちに先に下がる（moveUnits）ので、下がれる分だけ先まで追える。
      // 開始時の間だけにすると、遅く下がる敵に、いつまでも追いつけない（#163）
      const retreat = this.backstepping(u.target) ? this.cfg.speed * this.cfg.dt * this.cfg.backstepSpeedRatio : 0;
      const gap = distance - this.cfg.unitDiameter + retreat;
      return gap > EPS ? scale(delta, Math.min(step, gap) / distance) : null;
    }

    const point = this.nextPathPoint(u, time, time, true);
    return point ? sub(stepToward(u.pos, point, step), u.pos) : null;
  }

  private marchWait(u: UnitState, time: number): MarchWait | undefined {
    if (u.pathIdx >= u.path.length) return undefined;
    const departure = this.conditionWait(u, u.marchStart, time, 'departure');
    if (departure) return departure;
    if (time + EPS < u.resumeAt) return { kind: 'waypoint', remaining: u.resumeAt - time };
    return this.conditionWait(u, u.path[u.pathIdx - 1]?.next, time, 'waypoint');
  }

  private conditionWait(u: UnitState, condition: MarchStart | undefined, time: number, stage: 'departure' | 'waypoint'): MarchWait | undefined {
    if (!condition) return undefined;
    if (condition.kind === 'time') {
      return time + EPS < condition.seconds ? { kind: stage, remaining: condition.seconds - time } : undefined;
    }
    const allyId = qualify(u.side, condition.allyId);
    const arrival = condition.kind === 'arrival' ? this.waypointArrivals.get(allyId)?.get(condition.waypointId) : undefined;
    const released = condition.kind === 'contact'
      ? this.contacted.has(allyId)
      : arrival !== undefined && arrival <= time + EPS;
    if (released || (condition.fallback !== undefined && time + EPS >= condition.fallback)) return undefined;
    const fallbackRemaining = condition.fallback === undefined ? undefined : condition.fallback - time;
    return condition.kind === 'contact'
      ? { kind: 'contact', allyId, fallbackRemaining }
      : { kind: 'arrival', allyId, waypointId: condition.waypointId, fallbackRemaining };
  }

  private nextPathPoint(u: UnitState, time: number, conditionsAt = time, logWait = false): Vec | undefined {
    if (this.isMarchWaiting(u, time, conditionsAt, logWait)) return undefined;
    while (u.pathIdx < u.path.length && dist(u.pos, u.path[u.pathIdx]) <= EPS) {
      const waypointIndex = u.pathIdx++;
      const point = u.path[waypointIndex];
      this.logMarch({ time, kind: 'arrive', unit: u.id, waypointIndex });
      if (point.id) {
        let reached = this.waypointArrivals.get(u.id);
        if (!reached) this.waypointArrivals.set(u.id, reached = new Map());
        // 現在地と同じ頂点も、全隊が確認できる次のステップから合図にする。
        if (!reached.has(point.id)) reached.set(point.id, Math.max(time, (this.steps + 1) * this.cfg.dt));
      }
      const wait = point.wait ?? 0;
      u.resumeAt = wait > EPS ? time + wait : 0;
      if (this.isMarchWaiting(u, time, conditionsAt, logWait)) return undefined;
    }
    return u.path[u.pathIdx];
  }

  private isMarchWaiting(unit: UnitState, time: number, conditionsAt: number, logWait: boolean): boolean {
    const wait = this.marchWait(unit, conditionsAt);
    if (wait && logWait) this.recordMarchWait(unit, wait, time, conditionsAt);
    return Boolean(wait);
  }

  /**
   * 部隊の移動。各部隊は指示に従って最大 speed*dt 進む。
   * - 戦闘中（接敵中）の部隊は動かない
   * - 重なる移動は行わない。まず「重ならずに全量動ける部隊」を順に動かし、
   *   動けた部隊があれば繰り返す（前の部隊が進めば後ろも同じステップで進める）
   * - 直進がふさがれた場合、接触する位置まで進む。進軍中や敵を追う部隊は、残りの移動量で味方を回り込む
   */
  private moveUnits(endTime: number): Set<UnitState> {
    const cfg = this.cfg;
    const step = cfg.speed * cfg.dt;
    // 処理順：両軍を交互に並べ、先手の軍をステップごとに入れ替える。
    // 敵どうしが同じステップに近づく場合は、処理順によらず間を分け合う（fractionWithinShare）。
    const p = this.alive('player');
    const e = this.alive('enemy');
    const [first, second] = this.steps % 2 === 0 ? [p, e] : [e, p];
    const interleaved: UnitState[] = [];
    for (let i = 0; i < Math.max(first.length, second.length); i++) {
      if (i < first.length) interleaved.push(first[i]);
      if (i < second.length) interleaved.push(second[i]);
    }
    // 後退する部隊は、ほかの部隊より先に動かす（追う敵が、下がったあとの位置に対して重ならないように進めるため。#163）
    const order = [...interleaved.filter((u) => this.backstepping(u)), ...interleaved.filter((u) => !this.backstepping(u))];

    const arrived = new Set<UnitState>();
    let moves: Move[] = [];
    for (const unit of order) {
      if (this.engagedEnemies(unit).length > 0) continue;
      // 後退する部隊は、前進の backstepSpeedRatio 倍しか動かない（#163）
      const unitStep = this.backstepping(unit) ? step * cfg.backstepSpeedRatio : step;
      const delta = this.movement(unit, unitStep, this.time);
      if (!delta) continue;
      // 直進が接している味方にふさがれている部隊は、行き先へ向き直らずに、回り込みの処理（detourAroundAlly）に任せる。
      // 行き先へ回り終えてから回り込む向きへ回り直すと、その場の旋回を繰り返して進めなくなる（#75）。
      const blockedAhead = this.blockedByAnyAlly(unit, delta);
      // 向きを大きく変える部隊は、その場で回り終えてから進む（回っている間は、動く予定のない部隊として扱う）
      if (blockedAhead || !this.turnBeforeMove(unit, delta)) moves.push({ unit, delta, remaining: unitStep });
    }
    this.stepPlan.clear();
    this.stepHeading.clear();
    for (const { unit, delta } of moves) {
      this.stepHeading.set(unit, unit.heading);
      this.stepPlan.set(unit, { start: { ...unit.pos }, delta });
    }

    const blocked = new Map<UnitState, Move>();
    while (moves.length) {
      for (const { unit } of moves) blocked.delete(unit);
      for (const move of this.applyMoves(moves)) blocked.set(move.unit, move);
      const next: Move[] = [];
      let continues = false;
      for (const { unit, remaining } of moves) {
        if (this.atGoal(unit)) {
          arrived.add(unit);
          continue;
        }
        const waypoint = unit.pathIdx;
        // 到着時刻を記録し、次の区間へ進めるかはステップ開始時の条件で判定する。
        if (!this.chasing(unit)) this.nextPathPoint(unit, endTime, this.time, true);
        const reachedWaypoint = unit.pathIdx !== waypoint;
        if (reachedWaypoint) blocked.delete(unit);
        if (remaining <= EPS || this.engagedEnemies(unit).length > 0) continue;
        if (reachedWaypoint) {
          // 狼煙はこのステップの移動を記録した後、次の反応判定でまとめて確認する。
          this.updateReaction(unit, endTime, false);
          if (this.chasing(unit)) continue;
        }
        const delta = this.movement(unit, remaining, this.time);
        // 経由点で向きを大きく変えるときは、このステップはそこで止まり、次のステップから回る
        if (delta && !this.turnsTooFarThisStep(unit, delta)) {
          next.push({ unit, delta, remaining });
          continues ||= reachedWaypoint;
        }
      }
      // 経由点の先へ進む部隊がいれば、前が空く可能性のある部隊も再試行する。
      moves = continues ? next : [];
    }

    // 前の部隊が経由点を越えた後も直進できない場合にだけ回り込む。
    for (const move of blocked.values()) {
      this.detourAroundAlly(move);
      if (!this.chasing(move.unit)) this.nextPathPoint(move.unit, endTime, this.time, true);
      if (this.atGoal(move.unit)) arrived.add(move.unit);
    }
    return arrived;
  }

  private atGoal(unit: UnitState): boolean {
    const goal = this.goals[unit.side === 'player' ? 'enemy' : 'player'];
    return dist(unit.pos, goal) <= this.cfg.goalRadius + EPS;
  }

  private applyMoves(moves: Move[]): Move[] {
    let pending = moves;
    let progress = true;
    while (progress && pending.length) {
      progress = false;
      const rest: Move[] = [];
      for (const move of pending) {
        const { unit, delta } = move;
        // 回り込みの途中の部隊は、ふさいでいた味方が動いて道が空いても、向きを大きく変えるならまっすぐは進まない
        if (!this.turnsTooFarThisStep(unit, delta) && this.allowedFraction(unit, delta) >= 1 - EPS) {
          this.moveUnit(unit, delta);
          unit.detour = null;
          move.remaining -= len(delta);
          progress = true;
        } else {
          rest.push(move);
        }
      }
      pending = rest;
    }
    for (const move of pending) {
      const { unit, delta } = move;
      if (this.turnsTooFarThisStep(unit, delta)) continue;
      const fraction = this.allowedFraction(unit, delta);
      if (fraction <= EPS) continue;
      const traveled = scale(delta, fraction);
      this.moveUnit(unit, traveled);
      move.remaining -= len(traveled);
    }
    return pending;
  }

  private detourAroundAlly(move: Move): void {
    const { unit, remaining } = move;
    if (remaining <= EPS || this.atGoal(unit) || this.engagedEnemies(unit).length > 0) return;

    let destination = unit.target && this.chasing(unit)
      ? unit.reaction === 'advance' ? unit.target.pos : undefined
      : unit.path[unit.pathIdx];
    if (!destination) return;

    const clearance = this.cfg.allyCollisionDistance;
    const blocker = this.units.find((ally) =>
      ally !== unit && ally.alive && ally.side === unit.side && this.blockedByAlly(unit, move.delta, ally));
    if (!blocker) return;

    if (!this.chasing(unit) && dist(destination, blocker.pos) < clearance - EPS) {
      // 味方に重なる途中の点は飛ばす。終点がふさがれた場合は空くまで待つ。
      const arrivalTargets = this.arrivalTargets.get(unit.id);
      let next = unit.pathIdx;
      while (next < unit.path.length && dist(unit.path[next], blocker.pos) < clearance - EPS) {
        const point = unit.path[next];
        if ((point.id && arrivalTargets?.has(point.id)) || point.next || (point.wait ?? 0) > EPS) return;
        next++;
      }
      if (next === unit.path.length) return;
      unit.pathIdx = next;
      destination = unit.path[next];
      const direct = sub(stepToward(unit.pos, destination, remaining), unit.pos);
      if (maxFractionOutsideCircle(unit.pos, direct, blocker.pos, clearance, EPS) > 0) return;
    }
    const towardDestination = sub(destination, unit.pos);

    const radial = sub(unit.pos, blocker.pos);
    const radius = len(radial);
    if (radius <= EPS || radius < clearance - EPS) return;
    const cross = radial.x * towardDestination.y - radial.y * towardDestination.x;
    // いったん選んだ側を覚え、壁際などで次のステップに逆戻りしないようにする。
    // 新しく回り込むときは、今の向きから回る角度が小さい側へ回る（大きく回るほど、その場で止まる時間が延びるため。#75）。
    // 同じ角度なら、行き先に近い側へ回る。
    // 後退する部隊は向きを変えずに動くので、向きでは選ばずに、行き先に近い側へ回る
    // （向きで選ぶと、前を向いて下がる部隊が前寄りの側へ回り続け、行き先から離れていく。#206）。
    const turnFor = (direction: 1 | -1) =>
      Math.abs(this.turnAngle(unit, headingOf({ x: -radial.y * direction, y: radial.x * direction }, unit.side)));
    const byTurn = this.backstepping(unit) ? 0 : turnFor(1) + EPS < turnFor(-1) ? 1 : turnFor(-1) + EPS < turnFor(1) ? -1 : 0;
    const preferred = unit.detour?.blocker === blocker && !this.backstepping(unit)
      ? unit.detour.direction
      : byTurn !== 0 ? byTurn : Math.abs(cross) <= EPS ? this.headOnDetourDirection(unit, radial) : cross < 0 ? -1 : 1;
    const opposite = preferred === 1 ? -1 : 1;

    // 円の上を直線で結ぶと内側を横切るので、両端の接線を使って円の外側を回る。
    const halfStep = remaining / 2;
    const angle = 2 * Math.atan(halfStep / radius);
    for (const direction of [preferred, opposite] as const) {
      const tangent = scale({ x: -radial.y, y: radial.x }, direction * halfStep / radius);
      const firstFraction = this.allowedFraction(unit, tangent, blocker);
      if (firstFraction * halfStep <= EPS) continue;
      unit.detour = { blocker, direction };
      // 回り込む向きへ大きく向きを変えるときは、その場で回り終えてから回り込む
      if (this.turnBeforeMove(unit, tangent)) return;
      this.moveUnit(unit, scale(tangent, firstFraction));
      if (firstFraction < 1 || this.atGoal(unit) || this.engagedEnemies(unit).length > 0) return;
      const sin = direction * Math.sin(angle);
      const cos = Math.cos(angle);
      const end = add(blocker.pos, {
        x: radial.x * cos - radial.y * sin,
        y: radial.x * sin + radial.y * cos,
      });
      const last = sub(end, unit.pos);
      const lastFraction = this.allowedFraction(unit, last, blocker);
      this.moveUnit(unit, scale(last, lastFraction));
      return;
    }
  }

  /** 接しているどれかの味方に、delta の向きへの直進を少しも進めないほどふさがれているか */
  private blockedByAnyAlly(unit: UnitState, delta: Vec): boolean {
    return this.units.some((ally) => ally !== unit && ally.alive && ally.side === unit.side && this.blockedByAlly(unit, delta, ally));
  }

  /** 味方 ally に接していて、delta の向きへ少しも進めないか */
  private blockedByAlly(unit: UnitState, delta: Vec, ally: UnitState): boolean {
    const clearance = this.cfg.allyCollisionDistance;
    return dist(unit.pos, ally.pos) <= clearance + EPS && maxFractionOutsideCircle(unit.pos, delta, ally.pos, clearance, EPS) === 0;
  }

  /**
   * 行き先の真正面にふさがれたときの回り込む向き（接線 = direction × radial を 90° 回した向き）。
   * 回転の向きは上下を反転すると逆になるので、反転しても変わらない盤面の向きで決める：
   * 縦に並んだ味方なら戦場の中央の側（中央なら x の正の側）、横に並んだ味方なら敵陣の側へ回る。
   */
  private headOnDetourDirection(unit: UnitState, radial: Vec): 1 | -1 {
    // 接線の向きは (-radial.y, radial.x) × direction
    if (Math.abs(radial.y) > EPS) {
      const towardCenter = unit.pos.x <= EPS ? 1 : -1;
      return -towardCenter * Math.sign(radial.y) as 1 | -1;
    }
    const forward = unit.side === 'player' ? 1 : -1;
    return forward * Math.sign(radial.x) as 1 | -1;
  }

  /** 変位 d のうち、他部隊と重ならず戦場から出ずに進める割合。回り込み相手は接線で別途保証する。 */
  private allowedFraction(u: UnitState, d: Vec, around?: UnitState): number {
    const cfg = this.cfg;
    let f = 1;
    for (const o of this.units) {
      if (o === u || o === around || !o.alive) continue;
      const clearance = u.side === o.side ? cfg.allyCollisionDistance : cfg.unitDiameter;
      f = Math.min(f, u.side !== o.side && this.contested(u, o)
        ? this.fractionWithinShare(u, d, o)
        : maxFractionOutsideCircle(u.pos, d, o.pos, clearance, EPS));
      if (f <= 0) return 0;
    }
    // 戦場の外（中心が -fieldSize/2〜fieldSize/2 の外）には出ない
    const half = cfg.fieldSize / 2;
    const axis = (p: number, dd: number) => {
      if (dd > 0 && p + dd > half) return Math.max(0, (half - p) / dd);
      if (dd < 0 && p + dd < -half) return Math.max(0, (-half - p) / dd);
      return 1;
    };
    f = Math.min(f, axis(u.pos.x, d.x), axis(u.pos.y, d.y));
    return Math.max(0, f);
  }

  /** 両方がこのステップに動こうとした敵どうし（後退する部隊を除く） */
  private contested(u: UnitState, o: UnitState): boolean {
    // 後退する部隊は先に動くので、間を分け合わず、動いたあとの位置で重ならないようにする（#163）
    if (this.backstepping(u) || this.backstepping(o)) return false;
    return this.stepPlan.has(u) && this.stepPlan.has(o);
  }

  /**
   * 両方が動こうとした敵どうしは、開始時の間（中心間の距離 - unitDiameter）を、
   * それぞれが予定の移動で相手へ近づこうとした量の比で分け合い、自分の分までしか相手の側へ進めない。
   * - 開始位置と予定の移動だけで決まるので、どちらを先に動かしても結果が同じになる。
   * - 分けた量の和が間なので重ならない。相手が予定どおり動けなくても、間は毎ステップ縮むので、いずれ接敵の判定（間が EPS 以下）に入る。
   * - 相手が離れようとしていれば（壁で止まる場合を含む）、近づく側が間をすべて使える。
   */
  private fractionWithinShare(u: UnitState, d: Vec, o: UnitState): number {
    const pu = this.stepPlan.get(u)!;
    const po = this.stepPlan.get(o)!;
    const apart = sub(pu.start, po.start);
    const distance = len(apart);
    if (distance <= EPS) return 1;
    const n = scale(apart, 1 / distance);
    const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y;
    const approach = -dot(d, n);
    if (approach <= 0) return 1;
    // 相手へ近づく向きの成分（離れる予定なら 0）
    const plannedU = Math.max(0, -dot(pu.delta, n));
    const plannedO = Math.max(0, dot(po.delta, n));
    const ratio = plannedU + plannedO > 0 ? plannedU / (plannedU + plannedO) : 0.5;
    const share = (distance - this.cfg.unitDiameter) * ratio;
    // 開始位置から相手の側へ進んだ量
    const used = -dot(sub(u.pos, pu.start), n);
    const margin = share - used;
    if (margin <= 0) return 0;
    return Math.min(1, margin / approach);
  }

  private moveUnit(unit: UnitState, delta: Vec): void {
    const distance = len(delta);
    if (distance > EPS) {
      if (!this.chasing(unit) && unit.pathIdx < unit.path.length && this.marchingTo.get(unit) !== unit.pathIdx) {
        this.marchingTo.set(unit, unit.pathIdx);
        // 最初に移動が見える観戦フレームに合わせる。
        this.logMarch({ time: this.time + this.cfg.dt, kind: 'depart', unit: unit.id, waypointIndex: unit.pathIdx });
      }
      if (this.ripples.length > 0) {
        const segment = { start: unit.pos, delta, distance };
        const path = this.stepMovement.get(unit);
        if (path) path.push(segment);
        else this.stepMovement.set(unit, [segment]);
      }
      // 後退する部隊は、進んだ向きに向き直さない（向く敵の方へは turnWhileHolding で回る。#163）
      if (!this.backstepping(unit)) unit.heading = headingOf(delta, unit.side);
    }
    unit.pos = add(unit.pos, delta);
  }

  private rippleArrivalTime(unit: UnitState, signal: RippleSignal, from: number, to: number): number | undefined {
    const spread = this.cfg.battleRippleSpeed;
    let time = from;
    for (const { start, delta, distance } of this.stepMovement.get(unit) ?? []) {
      const duration = distance / this.cfg.speed;
      const interval = Math.min(duration, to - time);
      const offset = sub(start, signal.center);
      const velocity = scale(delta, 1 / duration);
      const radius = (time - signal.startedAt) * spread + EPS;
      // 部隊と波紋中心の距離の二乗から半径の二乗を引いた式の最小値を調べる。
      const quadratic = this.cfg.speed ** 2 - spread ** 2;
      const linear = 2 * (offset.x * velocity.x + offset.y * velocity.y - radius * spread);
      const constant = offset.x ** 2 + offset.y ** 2 - radius ** 2;
      const gap = (elapsed: number) => (quadratic * elapsed + linear) * elapsed + constant;
      if (constant <= 0) return time;
      const closest = quadratic > 0 ? Math.min(interval, Math.max(0, -linear / (2 * quadratic))) : interval;
      if (gap(closest) <= 0) {
        // この区間で最初に波紋に入る時刻を絞る。
        let lower = 0;
        let upper = closest;
        for (let i = 0; i < 48 && upper - lower > EPS; i++) {
          const middle = (lower + upper) / 2;
          if (gap(middle) <= 0) upper = middle;
          else lower = middle;
        }
        return time + upper;
      }
      time += duration;
      if (time >= to) return undefined;
    }
    const arrival = signal.startedAt + (dist(unit.pos, signal.center) - EPS) / spread;
    return arrival <= to ? Math.max(time, arrival) : undefined;
  }

  private remaining(): Record<Side, number> {
    const r = { player: 0, enemy: 0 };
    for (const u of this.units) if (u.alive) r[u.side] += u.strength;
    return r;
  }

  private updateRipples(units: UnitState[], time: number): BattleRipple[] {
    const { battleRippleRadius: maxRadius, battleRippleSpeed: speed, battleAlertDuration: duration } = this.cfg;
    const frames: BattleRipple[] = [];
    const previous = this.frames.at(-1);
    this.ripples = this.ripples.filter((signal) => {
      const expiresAt = signal.startedAt + maxRadius / speed;
      const sampleTime = Math.min(time, expiresAt);
      const radius = Math.min(maxRadius, (sampleTime - signal.startedAt) * speed);
      const startTime = previous?.time ?? time;
      for (const unit of units) {
        if (signal.notified.has(unit)) continue;
        const enemy = signal.enemies[unit.side];
        if (enemy.destroyedAt !== undefined && enemy.destroyedAt <= startTime + EPS) continue;
        const arrival = this.rippleArrivalTime(unit, signal, startTime, sampleTime);
        if (arrival === undefined || (enemy.destroyedAt !== undefined && enemy.destroyedAt <= arrival + EPS)) continue;
        signal.notified.add(unit);
        const until = arrival + duration;
        unit.alertUntil = Math.max(unit.alertUntil, until);
        if (enemy.alive) unit.warnings.set(enemy, Math.max(unit.warnings.get(enemy) ?? 0, until));
      }
      frames.push({ center: this.toOuter(signal.center), radius });
      // 最大半径に達したステップを処理してから消す。
      return sampleTime < expiresAt;
    });
    return frames;
  }

  private recordFrame(): void {
    const time = this.time;
    const units = this.alive();
    const ripples = this.updateRipples(units, time);
    this.frames.push({
      time,
      ripples,
      units: units.map((u) => {
        const engaged = this.engagedEnemies(u).length > 0;
        const marchWait = !engaged && (!this.chasing(u) || u.reaction === 'hold') ? this.marchWait(u, time) : undefined;
        this.recordMarchWait(u, this.chasing(u) ? undefined : marchWait, time);
        return {
          id: u.id,
          side: u.side,
          type: u.type,
          ...this.toOuter(u.pos),
          heading: u.heading,
          strength: u.strength,
          engaged,
          alerted: u.alertUntil > time + EPS,
          ...(marchWait && { marchWait }),
        };
      }),
    });
  }

  private recordMarchWait(unit: UnitState, wait: MarchWait | undefined, time: number, conditionsAt = time): void {
    if (!wait) {
      this.loggedWait.delete(unit);
      return;
    }
    const waypointIndex = unit.pathIdx;
    const fixed = wait.kind === 'waypoint' && conditionsAt + EPS < unit.resumeAt;
    const kind = fixed ? 'fixed' : wait.kind;
    const previous = this.loggedWait.get(unit);
    if (previous?.waypointIndex === waypointIndex && previous.kind === kind) return;
    this.loggedWait.set(unit, { waypointIndex, kind });
    this.marchingTo.delete(unit);
    const elapsed = time - conditionsAt;
    if ('remaining' in wait) {
      wait = { ...wait, remaining: Math.max(0, wait.remaining - elapsed) };
    } else if (wait.fallbackRemaining !== undefined) {
      wait = { ...wait, fallbackRemaining: Math.max(0, wait.fallbackRemaining - elapsed) };
    }
    this.logMarch({ time, kind: 'wait', unit: unit.id, waypointIndex, position: this.toOuter(unit.pos), wait, fixed });
  }

  private finish(winner: Winner, reason: EndReason): void {
    this.finished = true;
    const remaining = this.remaining();
    this.result = {
      winner,
      reason,
      time: this.time,
      remaining,
      survivors: { player: this.alive('player').length, enemy: this.alive('enemy').length },
    };
  }

  /** 終了するまで進める */
  run(): BattleResult & { events: BattleEvent[]; marchEvents: MarchEvent[] } {
    while (!this.finished) this.step();
    return { ...this.result!, frames: this.frames, events: this.events, marchEvents: this.marchEvents };
  }
}

/** 対戦を最後まで実行して結果を返す */
export function runBattle(
  setup: BattleSetup,
  cfg: GameConfig = makeConfig(),
  commanders: Readonly<Record<string, Commander>> = {},
) {
  return new Simulation(setup, cfg, commanders).run();
}
