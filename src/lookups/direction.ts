// src/lookups/direction.ts
//
// The factor a group member carries: it counts into its group's sum as added
// (+1) or subtracted (-1). The vocabulary lives here, beside the reduce that
// applies it, so every kind's groups module reads and writes a direction cell
// the same way without importing another kind. Only these two values exist: a
// misread cell turns a sum into a difference that looks real, so a cell is
// matched against a STATED list and anything else states no direction.

/** How a member counts into its group's sum. */
export type Direction = 'forward' | 'reversed';

/** The multiplier a direction is, which is what reaches the reduce. */
export function signOf(direction: Direction): 1 | -1 {
  return direction === 'reversed' ? -1 : 1;
}

/**
 * The cells a direction column may carry, matched trimmed and
 * case-insensitively. A blank cell is `forward`. `REVERSED_CELLS` is asked
 * first, so `-1` is never read as the `1` inside it.
 */
const REVERSED_CELLS = new Set([
  '-1',
  '-',
  'reverse',
  'reversed',
  'rev',
  'r',
  'negative',
  'subtracted',
]);
const FORWARD_CELLS = new Set(['', '1', '+1', '+', 'forward', 'fwd', 'f', 'positive', 'added']);

/** The direction a cell states, or undefined when it states neither. */
export function directionOf(cell: string): Direction | undefined {
  const text = cell.trim().toLowerCase();
  if (REVERSED_CELLS.has(text)) return 'reversed';
  if (FORWARD_CELLS.has(text)) return 'forward';
  return undefined;
}

/** Every accepted spelling, for the mapping pane to show up front. */
export function directionSpellings(): { forward: string[]; reversed: string[] } {
  return {
    forward: [...FORWARD_CELLS].filter((cell) => cell !== ''),
    reversed: [...REVERSED_CELLS],
  };
}

/** The cell an Area, Bus or Generator editor writes in its `Sign` column. */
export function signCell(direction: Direction): 'added' | 'subtracted' {
  return direction === 'reversed' ? 'subtracted' : 'added';
}
