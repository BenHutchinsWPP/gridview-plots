// src/figure/duration.ts
//
// The duration pane as a figure: each line's kept hours sorted ascending and
// spread over 0-100 % of interval, as the pane draws them, so Cases with
// different kept-hour counts overlay. The x axis reads as the pane's does
// (`% of interval`, whole-percent ticks) over the pane's zoom window.
//
// The sort is monotonic, so thinning a curve keeps its shape exactly: each
// output column's lowest and highest point are its first and last.
//
// The percentile dots (`DURATION_MARKS`) are the pane's and the figure's
// alike: a dot's value is `percentile`, the interpolation the stats columns
// use, so a P25 dot reads what the drawer's p25 cell does; with the dots on,
// the x ticks are those percents (`durationTicks`).

import { percentile } from '../kernels';

import { formatNumber } from '../ui/chart-format';
import { circle, polyline, text } from './svg';
import { thinLine } from './thin';
import { COLUMNS_PER_PT } from './time';
import type { PaneRenderer } from './build';

/** The pane's x-axis title. */
const DURATION_X_TITLE = '% of interval';

/** Room a tick label takes, in points: a label per this much width at most. */
const TICK_ROOM_PT = 40;

/** The percents a duration curve marks: the levels an analyst quotes. */
export const DURATION_MARKS: readonly number[] = [5, 25, 50, 75, 95];

/** The x ticks with the dots on: the marked percents inside the window,
 * without the ends, whose labels would run into 5% and 95%; null when fewer
 * than two fall in it, so a deep zoom keeps the ordinary ticks. */
export function durationTicks(window: readonly [number, number]): number[] | null {
  const ticks = DURATION_MARKS.filter((at) => at >= window[0] - 1e-9 && at <= window[1] + 1e-9);
  return ticks.length >= 2 ? ticks : null;
}

const MARK_R = 1.8;
const MARK_RING = 0.7;
const LABEL_PT = 6.5;
const LABEL_INK = '#333333';

const sortedCache = new WeakMap<object, Float64Array>();

/** A line's kept values, ascending. A single kept hour is a flat curve, as
 * the pane draws it. */
function sortedOf(values: ArrayLike<number>): Float64Array {
  const held = sortedCache.get(values);
  if (held) return held;
  const kept: number[] = [];
  for (let hour = 0; hour < values.length; hour++) {
    if (!Number.isNaN(values[hour])) kept.push(values[hour]);
  }
  kept.sort((a, b) => a - b);
  const sorted = Float64Array.from(kept.length === 1 ? [kept[0], kept[0]] : kept);
  sortedCache.set(values, sorted);
  return sorted;
}

/** The sorted positions inside a window in % of interval, as fractional
 * indexes and the whole ones between them; `[0, -1]` for an empty line. */
function positions(
  sorted: Float64Array,
  window: readonly [number, number],
): { x0: number; x1: number; from: number; to: number } {
  const last = sorted.length - 1;
  const x0 = (window[0] / 100) * last;
  const x1 = (window[1] / 100) * last;
  let from = Math.max(0, Math.ceil(x0));
  let to = Math.min(last, Math.floor(x1));
  // A window narrower than one step still shows the step it falls in.
  if (last >= 0 && from > to) from = to = Math.min(last, Math.max(0, Math.round(x0)));
  return { x0, x1, from, to };
}

/** The duration renderer; `percentiles` is the pane's dots, when ticked. */
export function durationPane(percentiles?: { readonly values: boolean }): PaneRenderer {
  return {
    lead: (what) => `Duration curve of ${what}`,
    xTitle: DURATION_X_TITLE,
    ...(percentiles !== undefined
      ? {
          notes: () => [
            `Dots mark the ${DURATION_MARKS.slice(0, -1).join('th, ')}th and ${DURATION_MARKS[DURATION_MARKS.length - 1]}th percentiles of each curve.`,
          ],
        }
      : {}),

    extent(values, window) {
      const sorted = sortedOf(values);
      if (sorted.length === 0) return [Infinity, -Infinity];
      const { from, to } = positions(sorted, window);
      return [sorted[from], sorted[to]];
    },

    // A duration curve reorders hours, so a zoom narrows the ranks shown, not
    // which hours are in them: every kept hour is part of the curve, over
    // every year the longest line spans.
    hoursShown(lines) {
      const length = Math.max(0, ...lines.map((values) => values.length));
      let count = 0;
      for (let hour = 0; hour < length; hour++) {
        if (lines.some((values) => hour < values.length && !Number.isNaN(values[hour]))) count++;
      }
      return count;
    },

    xTicks(window, plotWidth) {
      const [p0, p1] = window;
      const span = p1 - p0;
      if (!(span > 0)) return [];
      const marked = percentiles !== undefined ? durationTicks(window) : null;
      if (marked !== null) {
        return marked.map((at) => ({ at: (at - p0) / span, label: `${at}%` }));
      }
      const most = Math.max(2, Math.floor(plotWidth / TICK_ROOM_PT));
      const step = [1, 2, 5, 10, 20, 25, 50, 100].find((s) => span / s <= most) ?? 100;
      const ticks: { at: number; label: string }[] = [];
      for (let at = Math.ceil(p0 / step) * step; at <= p1 + 1e-9; at += step) {
        ticks.push({ at: (at - p0) / span, label: `${Math.round(at)}%` });
      }
      return ticks;
    },

    marks(lines, window, frame) {
      const [p0, p1] = window;
      const columns = Math.max(1, Math.round(frame.width * COLUMNS_PER_PT));
      const out: string[] = [];
      for (const entry of lines) {
        const sorted = sortedOf(entry.values);
        if (sorted.length === 0) continue;
        const last = sorted.length - 1;
        const { x0, x1, from, to } = positions(sorted, window);
        const xOf = (index: number) =>
          frame.left + (((index / last) * 100 - p0) / (p1 - p0)) * frame.width;
        for (const run of thinLine(sorted, from, to, x0, x1, columns)) {
          const points = run.map(([index, value]) => [xOf(index), entry.y(value)] as const);
          if (points.length === 1) {
            out.push(circle(points[0][0], points[0][1], entry.stroke.width, entry.stroke.color));
          } else {
            out.push(polyline(points, entry.stroke));
          }
        }
      }
      if (percentiles === undefined) return out;
      // Dots and their values over every curve, so no line hides a number.
      const labels: string[] = [];
      for (const entry of lines) {
        const sorted = sortedOf(entry.values);
        if (sorted.length === 0) continue;
        for (const percent of DURATION_MARKS) {
          if (percent < p0 || percent > p1) continue;
          // At the percent, as the pane and the tick put it, on the line
          // between the two sorted points either side of it.
          const value = percentile(sorted, percent / 100);
          const x = frame.left + ((percent - p0) / (p1 - p0)) * frame.width;
          const y = entry.y(value);
          if (y < frame.top || y > frame.top + frame.height) continue;
          out.push(circle(x, y, MARK_R + MARK_RING, '#ffffff'));
          out.push(circle(x, y, MARK_R, entry.stroke.color));
          if (percentiles.values) {
            labels.push(
              text(formatNumber(value), x - 3, y - 3, {
                size: LABEL_PT,
                anchor: 'end',
                fill: LABEL_INK,
              }),
            );
          }
        }
      }
      return [...out, ...labels];
    },
  };
}
