// src/calc/units.ts
//
// The units the Calculation editor offers: every unit the table kinds' rule
// files know, merged into one list, and whether a sum over hours means
// anything for it. It holds the shape and the merge only; a kind's rule data
// is handed in by `src/app/browse-wiring.ts`, so this module imports no kind.

export interface UnitChoice {
  readonly unit: string;
  readonly label: string;
  readonly temporal: 'SUM' | 'MEAN';
}
export interface UnitRuleIn {
  readonly unit: string;
  readonly temporal: 'SUM' | 'MEAN';
}

const FIXED_ORDER = ['MW', 'MWh', '$', 'k$', '$/MWh', '$/MW', '%', 'kV', 'MMBtu', 'h'];

/** The known units in the fixed order, then any other in list order, then
 * `{ unit: '', label: 'ratio, no unit', temporal: 'MEAN' }`. Throws when two
 * lists disagree on a shared unit's temporal: that is a data error. */
export function mergeUnitChoices(lists: readonly (readonly UnitRuleIn[])[]): UnitChoice[] {
  const seen = new Map<string, 'SUM' | 'MEAN'>();
  for (const list of lists) {
    for (const rule of list) {
      if (rule.unit === '') continue;
      const known = seen.get(rule.unit);
      if (known !== undefined && known !== rule.temporal) {
        throw new Error(
          `unit ${rule.unit} is ${known} in one rule list and ${rule.temporal} in another`,
        );
      }
      seen.set(rule.unit, rule.temporal);
    }
  }
  const ordered = [
    ...FIXED_ORDER.filter((unit) => seen.has(unit)),
    ...[...seen.keys()].filter((unit) => !FIXED_ORDER.includes(unit)),
  ];
  return [
    ...ordered.map((unit) => ({ unit, label: unit, temporal: seen.get(unit)! })),
    { unit: '', label: 'ratio, no unit', temporal: 'MEAN' as const },
  ];
}

/** `undefined`: a Custom unit no list knows. */
export function temporalOfUnit(
  choices: readonly UnitChoice[],
  unit: string,
): 'SUM' | 'MEAN' | undefined {
  return choices.find((choice) => choice.unit === unit)?.temporal;
}
