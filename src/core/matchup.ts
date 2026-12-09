import type { UnitType } from './types';

/** 三すくみ：キーの兵種が値の兵種に有利 */
export const BEATS: Readonly<Record<UnitType, UnitType>> = Object.freeze({
  spear: 'cavalry',
  cavalry: 'archer',
  archer: 'spear',
});

/** attacker から見た defender との相性。有利なら 1、不利なら -1、どちらでもなければ 0 */
export function matchup(attacker: UnitType, defender: UnitType): -1 | 0 | 1 {
  if (BEATS[attacker] === defender) return 1;
  if (BEATS[defender] === attacker) return -1;
  return 0;
}
