// src/model/calendar.ts
//
// The calendar of a span of years, one 8,784-hour slot per year: one packed
// Uint32Array built once per (first year, number of years) and memoized.
// Every field is index arithmetic, never a Date object: `new Date(str)`
// shifts rows by a day in half the world's timezones.
// Every year is laid out on the leap calendar, so a date is the same index in
// every year; a non-leap year's Feb 29 is a phantom day whose hours are NaN.
//
// Bit layout of one packed entry (LSB first):
//   month      bits  0- 3  (4 bits)  1-12
//   dayOfMonth bits  4- 8  (5 bits)  1-31
//   dayOfWeek  bits  9-11  (3 bits)  0-6, 0 = Monday .. 6 = Sunday
//   hourOfDay  bits 12-16  (5 bits)  1-24 (hour-ending, HE)
//   season     bits 17-18  (2 bits)  0=Winter 1=Spring 2=Summer 3=Fall
//   year       bits 19-30 (12 bits)  absolute calendar year, 0-4095
//   phantom    bit  31     (1 bit)   Feb 29 of a non-leap year: a slot with
//                                    no real hours and no weekday. Bit 31 is
//                                    the sign bit of a JS int, so read it
//                                    with `>>>`.

import type { Filters, HourCondition, HoursPresent, TouCodes } from './types';

// Every year occupies a fixed leap-calendar slot, so the same date is the
// same index in every year and Cases of different years line up hour for hour.
export const YEAR_SLOT_HOURS = 8784;
export const YEAR_SLOT_DAYS = 366;

/** Slot month lengths: Feb always has its 29th day, real or phantom. */
export const SLOT_MONTH_LENGTHS: readonly number[] = [
  31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
];
/** Day of the slot each month starts on (Jan 0, Feb 31, Mar 60, ...). */
export const SLOT_MONTH_STARTS: readonly number[] = SLOT_MONTH_LENGTHS.map((_, m) =>
  SLOT_MONTH_LENGTHS.slice(0, m).reduce((a, b) => a + b, 0),
);

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Hours a Case actually has. The slot is storage, never a count: every
 * denominator and coverage check uses this, not `YEAR_SLOT_HOURS * numYears`. */
export function realHours(firstYear: number, numYears: number, skipsLeapDay = false): number {
  let hours = 0;
  for (let y = firstYear; y < firstYear + numYears; y++) hours += yearHours(y, skipsLeapDay);
  return hours;
}

/** Hours one year has: 8,784 for a leap year, 8,760 otherwise and for a leap
 * year whose line skips Feb 29. */
export function yearHours(year: number, skipsLeapDay = false): number {
  return isLeapYear(year) && !skipsLeapDay ? 8784 : 8760;
}

/** A Case's years: what `realHours` counts. */
export interface YearSpan {
  readonly firstYear: number;
  readonly numYears: number;
  /** A line that has no Feb 29 in its leap years: they count 8,760. */
  readonly skipsLeapDay?: true;
  /** Nothing states a year: `firstYear` is `STAND_IN_YEAR`, counted on but
   * never printed. Only `YEARLESS` sets it; a rebuild of a span from its
   * fields drops it, and the stand-in then reads as a real year. */
  readonly yearless?: true;
}

/**
 * The calendar a series is counted on when nothing states its year -- a series
 * with no `caseId`, or a case none of whose tables carries a year. Arithmetic
 * only: whether a year is real is `yearless`, never this value, since a file
 * may carry 2029 itself.
 *
 * Not any year will do: it decides whether the slot's Feb 29 is a real day.
 * 2029 is not a leap year, so its Feb 29 is phantom and holds no hours, and
 * its Jan 1 is a Monday as in 2024, so weekdays match 2024's through Feb 28.
 * Beyond that it only picks the weekdays, which such a series has none of in
 * truth, so it is one constant for every caller to share: the box plot and
 * the interval pane would otherwise disagree about a Monday. Changing it
 * moves the weekday of every series with no stated year.
 */
export const STAND_IN_YEAR = 2029;

/** The span of a series with no stated year. */
export const YEARLESS: YearSpan = Object.freeze({
  firstYear: STAND_IN_YEAR,
  numYears: 1,
  yearless: true,
});

/** The first year a span states, `undefined` for a yearless one. */
export function statedFirstYear(span: YearSpan): number | undefined {
  return span.yearless ? undefined : span.firstYear;
}

/** The years a loaded table states, read structurally so a new kind takes
 * part by carrying `firstYear` and `numYears`. `null` is unknown. */
export function spanOfTable(data: unknown): YearSpan | null {
  const table = data as Partial<YearSpan> | null;
  return typeof table?.firstYear === 'number' && typeof table.numYears === 'number'
    ? { firstYear: table.firstYear, numYears: table.numYears }
    : null;
}

/** The denominator of one count taken over several Cases' lines: the most
 * real hours any of them has. Cases share the slot hour for hour, so this is
 * what their union can hold: non-leap Cases alone read 8,760, a leap Case
 * makes it 8,784, and no unfiltered non-leap Case reads "8,760 of 8,784".
 * 0 for no span; the caller names its own neutral Case. */
export function mostRealHours(spans: readonly YearSpan[]): number {
  let most = 0;
  for (const span of spans)
    most = Math.max(most, realHours(span.firstYear, span.numYears, span.skipsLeapDay === true));
  return most;
}

/** A Years filter against the years now loaded: the chosen years still
 * loaded, or `null` when none are left or they are every loaded year, as a
 * chip row snaps an empty or full selection to "no constraint". `years`
 * itself when nothing changed. Without it a filter on an unloaded year would
 * empty every line with no chip to clear. */
export function yearsStillLoaded(
  years: Set<number> | null,
  loaded: readonly number[],
): Set<number> | null {
  if (years === null) return null;
  const kept = new Set(loaded.filter((year) => years.has(year)));
  if (kept.size === 0 || kept.size === loaded.length) return null;
  return kept.size === years.size ? years : kept;
}

const MONTH_SHIFT = 0;
const MONTH_BITS = 4;
const MONTH_MASK = (1 << MONTH_BITS) - 1;

const DAY_SHIFT = MONTH_SHIFT + MONTH_BITS;
const DAY_BITS = 5;
const DAY_MASK = (1 << DAY_BITS) - 1;

const DOW_SHIFT = DAY_SHIFT + DAY_BITS;
const DOW_BITS = 3;
const DOW_MASK = (1 << DOW_BITS) - 1;

const HOUR_SHIFT = DOW_SHIFT + DOW_BITS;
const HOUR_BITS = 5;
const HOUR_MASK = (1 << HOUR_BITS) - 1;

const SEASON_SHIFT = HOUR_SHIFT + HOUR_BITS;
const SEASON_BITS = 2;
const SEASON_MASK = (1 << SEASON_BITS) - 1;

const YEAR_SHIFT = SEASON_SHIFT + SEASON_BITS;
const YEAR_BITS = 12;
const YEAR_MASK = (1 << YEAR_BITS) - 1;

export const PHANTOM_DAY_SHIFT = YEAR_SHIFT + YEAR_BITS;

export const SEASON_NAMES = ['Winter', 'Spring', 'Summer', 'Fall'] as const;

/** `DAY_NAMES` follows this file's dayOfWeek: 0 = Monday .. 6 = Sunday. */
// Two rows of six, so the twelve read as a calendar.
// prettier-ignore
export const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;
export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/**
 * TOU categories, indexed by the code stored in CaseData.tou. TOU is read
 * from the file and never recomputed; utilities vary the OnPeak window but the
 * file only distinguishes OnPeak/OffPeak.
 */
export const TOU_LABELS = ['OffPeak', 'OnPeak'] as const;

export function getMonth(entry: number): number {
  return (entry >>> MONTH_SHIFT) & MONTH_MASK;
}

export function getDayOfMonth(entry: number): number {
  return (entry >>> DAY_SHIFT) & DAY_MASK;
}

export function getDayOfWeek(entry: number): number {
  return (entry >>> DOW_SHIFT) & DOW_MASK;
}

export function getHourOfDay(entry: number): number {
  return (entry >>> HOUR_SHIFT) & HOUR_MASK;
}

export function getSeason(entry: number): number {
  return (entry >>> SEASON_SHIFT) & SEASON_MASK;
}

export function getYear(entry: number): number {
  return (entry >>> YEAR_SHIFT) & YEAR_MASK;
}

export function isPhantomDay(entry: number): boolean {
  return entry >>> PHANTOM_DAY_SHIFT === 1;
}

function seasonOf(month: number): number {
  if (month === 12 || month <= 2) return 0; // Winter: Dec/Jan/Feb
  if (month <= 5) return 1; // Spring: Mar/Apr/May
  if (month <= 8) return 2; // Summer: Jun/Jul/Aug
  return 3; // Fall: Sep/Oct/Nov
}

/**
 * Day of week via Sakamoto's algorithm -- pure integer arithmetic, no Date
 * object anywhere. Returns 0=Monday .. 6=Sunday.
 */
function dayOfWeek(year: number, month: number, day: number): number {
  const t = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
  let y = year;
  if (month < 3) y -= 1;
  const sundayZero =
    (y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + t[month - 1] + day) % 7;
  return (sundayZero + 6) % 7; // remap 0=Sunday..6=Saturday -> 0=Monday..6=Sunday
}

const yearCache = new Map<number, Uint32Array>();
const spanCache = new Map<string, Uint32Array>();

/** Build (or return the memoized) packed calendar of `numYears` slots from
 * `firstYear`, slot after slot. Each slot differs only in its weekdays, its
 * phantom Feb 29 and its year bits, so each span gets its own array, built
 * once. */
export function buildCalendar(firstYear: number, numYears: number): Uint32Array {
  const key = `${firstYear}:${numYears}`;
  const cached = spanCache.get(key);
  if (cached) return cached;
  const calendar = new Uint32Array(numYears * YEAR_SLOT_HOURS);
  for (let y = 0; y < numYears; y++) calendar.set(yearCalendar(firstYear + y), y * YEAR_SLOT_HOURS);
  spanCache.set(key, calendar);
  return calendar;
}

function yearCalendar(year: number): Uint32Array {
  const cached = yearCache.get(year);
  if (cached) return cached;
  if (year < 0 || year > YEAR_MASK) throw new Error(`year ${year} does not fit the calendar`);

  const leap = isLeapYear(year);
  const calendar = new Uint32Array(YEAR_SLOT_HOURS);
  let h = 0;
  for (let month = 1; month <= 12; month++) {
    const season = seasonOf(month);
    const length = SLOT_MONTH_LENGTHS[month - 1];
    for (let day = 1; day <= length; day++) {
      // A phantom Feb 29 has no weekday: its dayOfWeek bits stay 0, and
      // buildMask drops the flagged hour before reading them.
      const phantom = !leap && month === 2 && day === 29;
      const dow = phantom ? 0 : dayOfWeek(year, month, day);
      for (let hourOfDay = 1; hourOfDay <= 24; hourOfDay++) {
        calendar[h++] =
          ((month << MONTH_SHIFT) |
            (day << DAY_SHIFT) |
            (dow << DOW_SHIFT) |
            (hourOfDay << HOUR_SHIFT) |
            (season << SEASON_SHIFT) |
            (year << YEAR_SHIFT) |
            ((phantom ? 1 : 0) << PHANTOM_DAY_SHIFT)) >>>
          0;
      }
    }
  }
  yearCache.set(year, calendar);
  return calendar;
}

/** How many of a Case's real hours `seen` flags, year slot by year slot. A
 * phantom hour never counts, so a coverage check against `realHours` reads a
 * non-leap year's Feb 29 as expected-absent, never as a gap. */
export function realHoursSeen(
  seen: ArrayLike<number>,
  firstYear: number,
  numYears: number,
): number {
  const calendar = buildCalendar(firstYear, numYears);
  let count = 0;
  for (let h = 0; h < calendar.length; h++) {
    if (seen[h] && !isPhantomDay(calendar[h])) count++;
  }
  return count;
}

/**
 * Where `year`'s slot starts in a Condition's `keep`, or -1 where it does not
 * cover the year. A one-year Condition applies by date to every year, as every
 * other date alignment does; a multi-year one answers only for its own years.
 */
function conditionSlot(condition: HourCondition, year: number): number {
  if (condition.span.numYears === 1) return 0;
  const offset = year - condition.span.firstYear;
  return offset >= 0 && offset < condition.span.numYears ? offset * YEAR_SLOT_HOURS : -1;
}

/**
 * Why a Condition leaves a line or table over `span` no hour at all, or
 * undefined when it keeps some. An all-zero mask says nothing on screen, so
 * whatever is drawn or listed under one states this instead. `span` null is
 * years unknown: only a reason that holds for every year is given.
 */
export function conditionRefusal(
  condition: HourCondition | null | undefined,
  span: YearSpan | null,
): string | undefined {
  if (!condition) return undefined;
  const { name, keep, testedOn } = condition;
  if (condition.refusal !== undefined) return `Condition ${name}: ${condition.refusal}`;
  const tested = testedOn === '' ? '' : ` (tested on ${testedOn})`;
  const none = (held: Uint8Array) =>
    held.includes(0) ? 'is true in no hour' : 'has no data to test';
  if (!keep.includes(1)) return `${name} ${none(keep)}${tested}.`;
  if (span === null) return undefined;
  const covered: number[] = [];
  let untested = true;
  for (let year = span.firstYear; year < span.firstYear + span.numYears; year++) {
    const start = conditionSlot(condition, year);
    if (start < 0) continue;
    const slot = keep.subarray(start, start + YEAR_SLOT_HOURS);
    if (slot.includes(1)) return undefined;
    if (slot.includes(0)) untested = false;
    covered.push(year);
  }
  const years = (first: number, last: number) => (first === last ? `${first}` : `${first}–${last}`);
  return covered.length === 0
    ? `${name} does not cover ${years(span.firstYear, span.firstYear + span.numYears - 1)}${tested}.`
    : `${name} ${untested ? 'has no data to test in' : 'is true in no hour of'} ` +
        `${years(covered[0], covered[covered.length - 1])}${tested}` +
        (covered.length < span.numYears ? ', and does not cover the other years.' : '.');
}

/**
 * Keep-mask over the calendar (1 = keep); `null` in a Filters field means no
 * constraint. Pass `out` to reuse a buffer. Callers pass THIS table's own
 * span calendar and TOU codes, never a shared calendar: two vintages
 * disagree about which hour is a Sunday.
 */
export function buildMask(
  filters: Filters,
  calendar: Uint32Array,
  touBitmap: Uint8Array,
  out?: Uint8Array,
): Uint8Array {
  const mask = out ?? new Uint8Array(calendar.length);
  const { years, dates, hoursOfDay, daysOfWeek: daysOfWeekFilter, seasons, tou } = filters;
  // Day d of the slot is hours 24d … 24d + 23 in every year, so a day's
  // hours need no calendar lookup, and a date matches in every year slot.
  let days: Uint8Array | null = null;
  if (dates !== null) {
    days = new Uint8Array(YEAR_SLOT_DAYS);
    for (const run of dates) days.fill(1, run.start, run.end + 1);
  }

  for (let h = 0; h < calendar.length; h++) {
    const entry = calendar[h];
    let keep = 1;
    // A phantom hour is no hour at all, whatever the filters ask for.
    if (isPhantomDay(entry)) keep = 0;
    else if (years !== null && !years.has(getYear(entry))) keep = 0;
    else if (days !== null && days[Math.floor((h % YEAR_SLOT_HOURS) / 24)] === 0) keep = 0;
    else if (daysOfWeekFilter !== null && !daysOfWeekFilter.has(getDayOfWeek(entry))) keep = 0;
    else if (hoursOfDay !== null && !hoursOfDay.has(getHourOfDay(entry))) keep = 0;
    else if (seasons !== null && !seasons.has(SEASON_NAMES[getSeason(entry)])) keep = 0;
    else if (tou !== null && !tou.has(TOU_LABELS[touBitmap[h]])) keep = 0;
    mask[h] = keep;
  }
  // Last, and only ever clearing: the Condition joins the others by "and".
  // Loose `null` check: a caller with no Condition may leave the field out.
  const { condition } = filters;
  if (condition != null) {
    for (let start = 0; start < calendar.length; start += YEAR_SLOT_HOURS) {
      const from = conditionSlot(condition, getYear(calendar[start]));
      const end = Math.min(start + YEAR_SLOT_HOURS, calendar.length);
      for (let h = start; h < end; h++) {
        if (from < 0 || condition.keep[from + h - start] !== 1) mask[h] = 0;
      }
    }
  }
  return mask;
}

// Hours per plane of a bundle entry saved before Feb 29 was kept, leap year or not.
const PRE_SLOT_HOURS = 8760;

/** What a saved table entry carries on its hours. */
export interface SavedHours {
  readonly year?: unknown;
  readonly firstYear?: unknown;
  readonly numYears?: unknown;
  readonly tou: TouCodes;
  readonly hoursPresent?: HoursPresent;
}

/**
 * A saved table's years and hours on the slot. An entry with `numYears` is
 * `firstYear`..`firstYear + numYears - 1`, its TOU and hours-present arrays
 * one slot per year, and is returned as it is. An entry without `numYears`
 * was written before Feb 29 was kept: one year, `year`, each plane 8,760
 * hours, Feb 29 dropped even in a leap year. Feb 29 is INSERTED inside every
 * plane (cube NaN, TOU 0xff, `hoursPresent` 0), never padded at the end: that
 * would hand Feb 29 Mar 1's hours and leave every later hour a day off.
 * `planes` is the kind's (Area: areas × metrics); the caller checks the cube
 * against `planes × numYears × 8784`.
 */
export function savedHoursOnSlot(
  entry: SavedHours,
  cube: Float32Array,
  planes: number,
): { cube: Float32Array; tou: TouCodes; hoursPresent?: HoursPresent; span: YearSpan } {
  const { tou, hoursPresent } = entry;
  if (entry.numYears !== undefined) {
    const { firstYear, numYears } = entry;
    if (
      typeof firstYear !== 'number' ||
      !Number.isInteger(firstYear) ||
      typeof numYears !== 'number' ||
      !Number.isInteger(numYears) ||
      numYears < 1
    ) {
      throw new Error(
        `saved table states years ${String(firstYear)} + ${String(numYears)}; ` +
          `expected a first year and a whole number of years`,
      );
    }
    const hours = numYears * YEAR_SLOT_HOURS;
    const sizes: [string, number][] = [
      ['TOU array', tou.length],
      ['hours-present array', hoursPresent?.length ?? hours],
    ];
    for (const [what, length] of sizes) {
      if (length !== hours) {
        throw new Error(
          `saved ${what} is ${length} values, expected ${hours} ` +
            `(${numYears} years × ${YEAR_SLOT_HOURS} h)`,
        );
      }
    }
    return { cube, tou, hoursPresent, span: { firstYear, numYears } };
  }
  const sizes: [string, number, number][] = [
    ['cube', cube.length, planes * PRE_SLOT_HOURS],
    ['TOU array', tou.length, PRE_SLOT_HOURS],
    ['hours-present array', hoursPresent?.length ?? PRE_SLOT_HOURS, PRE_SLOT_HOURS],
  ];
  for (const [what, length, expected] of sizes) {
    if (length !== expected) {
      throw new Error(
        `saved ${what} is ${length} values, expected ${expected} ` +
          `(${PRE_SLOT_HOURS} h per plane, saved before Feb 29 was kept)`,
      );
    }
  }
  return {
    cube: insertFeb29(cube, planes, NaN),
    tou: insertFeb29(tou, 1, 0xff),
    hoursPresent: hoursPresent === undefined ? undefined : insertFeb29(hoursPresent, 1, 0),
    span: { firstYear: entry.year as number, numYears: 1 },
  };
}

// Feb 29 is day 59 of the slot; the 8,760-hour year has Mar 1 there.
export const FEB_29_HOUR = (SLOT_MONTH_STARTS[1] + 28) * 24;

function insertFeb29<T extends Float32Array | Uint8Array>(
  from: T,
  planes: number,
  fill: number,
): T {
  const out = new (from.constructor as new (length: number) => T)(planes * YEAR_SLOT_HOURS);
  for (let plane = 0; plane < planes; plane++) {
    const source = plane * PRE_SLOT_HOURS;
    const target = plane * YEAR_SLOT_HOURS;
    out.set(from.subarray(source, source + FEB_29_HOUR), target);
    out.fill(fill, target + FEB_29_HOUR, target + FEB_29_HOUR + 24);
    out.set(
      from.subarray(source + FEB_29_HOUR, source + PRE_SLOT_HOURS),
      target + FEB_29_HOUR + 24,
    );
  }
  return out;
}
