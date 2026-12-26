import { describe, expect, it } from 'vitest';
import { makeConfig, roleOf, runBattle, type ArmySetup, type Side, type UnitSetup } from '../src/core';
import { COMMANDERS, GENERAL_ID } from '../src/data/commanders';
import { PRESETS } from '../src/data/presets';
import { applyStrategy, presetStrategy, strategyLabel, strategyRoles, STRATEGY_IDS, type StrategyId } from '../src/data/strategies';
import { presetArmy } from '../src/ui/state';

/** 作戦は 15 マスの盤面（ゲームの既定）で確かめる */
const cfg = makeConfig();

/** 部隊 ID ごとの役割と目標（役割・目標の名前で比べる） */
function rolesById(army: ArmySetup) {
  return Object.fromEntries(army.units.map((unit) => [unit.id, `${roleOf(unit.operation, unit.objective)}:${unit.objective ?? 'base'}`]));
}

function applied(side: Side, id: StrategyId, guards: number, presetId = 'standard') {
  const army = presetArmy(presetId, side);
  applyStrategy(army, side, { id, guards }, cfg.fieldSize);
  return army;
}

describe('作戦（#200）', () => {
  // 標準型（15 マス）：守勢の c3・a2・a3 が自軍の本陣に一番近い。攻める 7 部隊の横の位置は、
  // s1 5.25・c1 6・s2 6.75・a1 7.5・s3 8.25・c2 9・s4 9.75
  const GUARDS = { c3: 'guard:base', a2: 'guard:base', a3: 'guard:base' };

  it('総攻撃：守り以外の全部隊が正面・本陣で、守りは予備（#216）', () => {
    expect(rolesById(applied('enemy', 'allOut', 3))).toEqual({
      s1: 'frontal:base', s2: 'frontal:base', s3: 'frontal:base', s4: 'frontal:base', c1: 'frontal:base', a1: 'frontal:base', c2: 'frontal:base',
      c3: 'reserve:base', a2: 'reserve:base', a3: 'reserve:base',
    });
  });

  it('中央突破：守り以外の全部隊が正面・すり抜け（#212）', () => {
    expect(rolesById(applied('enemy', 'centralBreak', 3))).toEqual({
      s1: 'frontal:slip', s2: 'frontal:slip', s3: 'frontal:slip', s4: 'frontal:slip', c1: 'frontal:slip', a1: 'frontal:slip', c2: 'frontal:slip', ...GUARDS,
    });
  });

  it('中央突破は、後ろの部隊が脇をすり抜けて、両翼包囲より先に敵の本陣に着く（団子型・守り 3 対 4。#212）', () => {
    const run = (objective?: 'front') => {
      const player = applied('player', 'centralBreak', 3, 'dango');
      if (objective) for (const unit of player.units) if (unit.objective === 'slip') unit.objective = objective;
      return runBattle({ player, enemy: applied('enemy', 'doubleEnvelopment', 4, 'dango') }, cfg, COMMANDERS);
    };
    expect(run()).toMatchObject({ winner: 'player', reason: 'goal' });
    // 前の中央突破（本陣手前を経由）では、先に本陣へ入られる
    expect(run('front')).toMatchObject({ winner: 'enemy', reason: 'goal' });
  });

  it('両翼包囲：左端の 2 部隊が迂回・本陣左、右端の 2 部隊が迂回・本陣右、残りは正面', () => {
    expect(rolesById(applied('enemy', 'doubleEnvelopment', 3))).toEqual({
      s1: 'flank:left', c1: 'flank:left', s2: 'frontal:base', a1: 'frontal:base', s3: 'frontal:base', c2: 'flank:right', s4: 'flank:right', ...GUARDS,
    });
  });

  it('迂回突破：攻める部隊が左寄り（ちょうど中央も含む）なら、左端の 2 部隊が迂回・本陣左。右寄りなら右端の 2 部隊が本陣右', () => {
    expect(rolesById(applied('enemy', 'flankBreak', 3))).toEqual({
      s1: 'flank:left', c1: 'flank:left', s2: 'frontal:base', a1: 'frontal:base', s3: 'frontal:base', c2: 'frontal:base', s4: 'frontal:base', ...GUARDS,
    });
    const army = presetArmy('standard', 'enemy');
    for (const unit of army.units) unit.pos = { ...unit.pos, x: unit.pos.x + 2 };
    // 右へ 2 マスずらす（守りの数 0。横の位置が一番大きいのは s4 11.75 と a3 11）
    applyStrategy(army, 'enemy', { id: 'flankBreak', guards: 0 }, cfg.fieldSize);
    expect(Object.fromEntries(Object.entries(rolesById(army)).filter(([, role]) => role !== 'frontal:base'))).toEqual({ a3: 'flank:right', s4: 'flank:right' });
  });

  it('専守防衛：守りの数によらず、全部隊が守備', () => {
    for (const guards of [0, 3, 5]) {
      expect(Object.values(rolesById(applied('enemy', 'totalDefense', guards)))).toEqual(Array(10).fill('guard:base'));
    }
  });

  it('待ち伏せ：守り以外の全部隊が待ち伏せ（#221）', () => {
    expect(rolesById(applied('enemy', 'ambush', 3))).toEqual({
      s1: 'ambush:base', s2: 'ambush:base', s3: 'ambush:base', s4: 'ambush:base', c1: 'ambush:base', a1: 'ambush:base', c2: 'ambush:base', ...GUARDS,
    });
  });

  it('待ち伏せは、攻めてきた敵を倒しきって勝ち、同じ場面の専守防衛は、時間切れまで決まらない（標準型・守り 3 対 3。#221）', () => {
    const run = (id: StrategyId) => runBattle({ player: applied('player', id, 3), enemy: applied('enemy', 'centralBreak', 3) }, cfg, COMMANDERS);
    expect(run('ambush')).toMatchObject({ winner: 'player', reason: 'annihilation' });
    expect(run('totalDefense').reason).toBe('timeout');
  });

  it('守りの数を変えると、自軍の本陣に近い部隊から守備（総攻撃は予備）になる', () => {
    for (const [id, guard] of [['allOut', 'reserve:base'], ['centralBreak', 'guard:base']] as const) {
      const guardsOf = (guards: number) => Object.entries(rolesById(applied('enemy', id, guards))).filter(([, role]) => role === guard).map(([unit]) => unit).sort();
      expect(guardsOf(0)).toEqual([]);
      expect(guardsOf(1)).toEqual(['c3']);
      expect(guardsOf(3)).toEqual(['a2', 'a3', 'c3']);
      // 次に近いのは、本陣の真正面（7.5, 13）の a1
      expect(guardsOf(4)).toEqual(['a1', 'a2', 'a3', 'c3']);
    }
  });

  it('青（自軍の本陣が下）でも、同じ配置なら同じ役割になる（左右は画面の左右）', () => {
    for (const id of STRATEGY_IDS) {
      for (const guards of [0, 3]) expect(rolesById(applied('player', id, guards))).toEqual(rolesById(applied('enemy', id, guards)));
    }
  });

  it('攻める部隊が少ないときは、正面が 1 部隊は残るように回り込む部隊を減らす', () => {
    const unit = (id: string, x: number): UnitSetup => ({ id, type: 'spear', pos: { x, y: 2 }, path: [], reaction: 'advance', commanderId: GENERAL_ID });
    const army = (n: number) => ({ units: Array.from({ length: n }, (_, i) => unit(`u${i}`, 1 + i)) });
    const roles = (n: number, id: StrategyId) => strategyRoles(army(n).units, 'player', { id, guards: 0 }, cfg.fieldSize).map((role) => role.objective);
    expect(roles(5, 'doubleEnvelopment')).toEqual(['left', 'left', 'base', 'right', 'right']);
    expect(roles(4, 'doubleEnvelopment')).toEqual(['left', 'base', 'base', 'right']);
    expect(roles(3, 'doubleEnvelopment')).toEqual(['left', 'base', 'right']);
    expect(roles(2, 'doubleEnvelopment')).toEqual(['base', 'base']);
    expect(roles(3, 'flankBreak')).toEqual(['left', 'left', 'base']);
    expect(roles(2, 'flankBreak')).toEqual(['left', 'base']);
    expect(roles(1, 'flankBreak')).toEqual(['base']);
    // 守りの数が部隊の数より多ければ、全部隊が守り（総攻撃は予備）
    expect(strategyRoles(army(2).units, 'player', { id: 'allOut', guards: 5 }, cfg.fieldSize).map((role) => role.operation)).toEqual(['reserve', 'reserve']);
  });

  it('作戦は役割（作戦・目標）だけを入れ、部隊の位置・兵種・個性は変えない。既定の作戦・目標は持たない', () => {
    const army = presetArmy('standard', 'enemy');
    army.units[0].traits = { sight: 'r5' };
    const before = structuredClone(army);
    applyStrategy(army, 'enemy', { id: 'doubleEnvelopment', guards: 3 }, cfg.fieldSize);
    army.units.forEach((unit, i) => {
      const { operation: _o, objective: _g, ...rest } = unit;
      const { operation: _bo, objective: _bg, ...beforeRest } = before.units[i];
      expect(rest).toEqual(beforeRest);
      expect(unit.operation).not.toBe('offense');
      expect(unit.objective).not.toBe('base');
    });
    expect(army.units.find((unit) => unit.id === 'c3')).not.toHaveProperty('objective');
  });

  it('プリセットは、総攻撃と、予備の部隊の数の守りで表せる（標準型 3・団子型 0・分散型 0）', () => {
    expect(Object.fromEntries(PRESETS.map((preset) => [preset.id, presetStrategy(preset.army)]))).toEqual({
      standard: { id: 'allOut', guards: 3 },
      dango: { id: 'allOut', guards: 0 },
      spread: { id: 'allOut', guards: 0 },
    });
    for (const preset of PRESETS) {
      for (const side of ['player', 'enemy'] as const) {
        const army = presetArmy(preset.id, side);
        const before = rolesById(army);
        applyStrategy(army, side, presetStrategy(army), cfg.fieldSize);
        expect(rolesById(army)).toEqual(before);
      }
    }
  });

  it('作戦の表示名：カスタムなら「カスタム（元：<作戦名>）」、作戦がなければ「なし（部隊ごと）」', () => {
    expect(strategyLabel({ id: 'doubleEnvelopment', guards: 2 })).toBe('両翼包囲');
    expect(strategyLabel({ id: 'doubleEnvelopment', guards: 2, custom: true })).toBe('カスタム（元：両翼包囲）');
    expect(strategyLabel(undefined)).toBe('なし（部隊ごと）');
  });
});
