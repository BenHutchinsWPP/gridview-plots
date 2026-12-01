// tests/test_kernels_area.mjs — aggregation and statistics kernels, on cases
// chosen to fail loudly where footguns give plausible numbers:
//
//   * Welford in f64, including a large mean with small spread (where f32
//     `sum(x^2)` is 58–878% wrong).
//   * A hand-computed weighted mean over 3 areas × 2 hours.
//   * `sum(w) == 0` and a missing weight column fall back to weight 1 with a
//     warning, never claiming to be weighted.
//   * A NaN input never poisons the result.
//   * Quantiles against a hand-sorted array.

import assert from 'node:assert/strict';
import './test_loader.mjs';

const {
  buildSeries,
  applyMask,
  stats,
  quantiles,
  sortAsc,
  pooledWeightedMean,
  createScratch,
  isAllZero,
} = await import('../src/tables/area/kernels.ts');
const { YEAR_SLOT_HOURS } = await import('../src/model/calendar.ts');
const { allAreas } = await import('../src/tables/area/groupings.ts');
const { ruleFor } = await import('../src/tables/area/rules.ts');

const HOURS = YEAR_SLOT_HOURS;
const areas = allAreas();

let checks = 0;
function ok(label) {
  checks++;
  console.log(`ok - ${label}`);
}

function close(actual, expected, tolerance, label) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected}, got ${actual} (tolerance ${tolerance})`,
  );
}

/** An AreaTable; `fill` returns values (NaN for a hole), `absent` lists
 * (area, metric) planes with presence 0. */
function makeCase(metrics, entityCount, fill, absent = []) {
  const cube = new Float32Array(areas.length * metrics.length * HOURS).fill(NaN);
  const presence = new Uint8Array(areas.length * metrics.length);
  const absentSet = new Set(absent.map(([a, m]) => `${a}:${m}`));

  for (let area = 0; area < entityCount; area++) {
    for (let metric = 0; metric < metrics.length; metric++) {
      if (absentSet.has(`${area}:${metric}`)) continue;
      presence[area * metrics.length + metric] = 1;
      const base = (area * metrics.length + metric) * HOURS;
      for (let hour = 0; hour < HOURS; hour++) cube[base + hour] = fill(area, metric, hour);
    }
  }
  // No `name` field: an AreaTable carries no name (the Case that owns
  // the table owns the name). buildSeries takes the label for its refusal text
  // as an argument instead, and defaults it when the caller has none.
  return {
    cube,
    areas,
    metrics,
    presence,
    tou: new Uint8Array(HOURS),
    sourceColumns: metrics,
    firstYear: 2035,
    numYears: 1,
  };
}

/** A mask that keeps only `hours`. */
function maskOf(hours) {
  const mask = new Uint8Array(HOURS);
  for (const hour of hours) mask[hour] = 1;
  return mask;
}

// ---------------------------------------------------------------- Welford

{
  // Textbook set: mean 5, sum of squared deviations 32, sample sd sqrt(32/7).
  const values = Float32Array.from([2, 4, 4, 4, 5, 5, 7, 9]);
  const result = stats(values, values.length);
  assert.equal(result.n, 8);
  close(result.mean, 5, 1e-12, 'mean');
  close(result.sd, Math.sqrt(32 / 7), 1e-12, 'sample sd');
  assert.equal(result.min, 2);
  assert.equal(result.max, 9);
  ok('Welford matches a hand-computed mean, sample sd, min and max');
}

{
  // The footgun-11 shape: a large mean with a tiny spread. Values are
  // 100000 + 0..99, whose exact sample variance is n(n+1)/12 = 841.6667.
  const n = 100;
  const values = new Float32Array(n);
  for (let i = 0; i < n; i++) values[i] = 100000 + i;
  const result = stats(values, n);
  const expectedSd = Math.sqrt((n * (n + 1)) / 12);
  close(result.mean, 100049.5, 1e-9, 'mean of a large-mean series');
  assert.ok(
    Math.abs(result.sd - expectedSd) / expectedSd < 1e-9,
    `sd relative error ${Math.abs(result.sd - expectedSd) / expectedSd} must stay under 1e-9`,
  );

  // What the rejected approach would have produced, computed here in f32 so
  // the error figure above is reproducible rather than asserted on faith.
  let sum = Math.fround(0);
  let sumSquares = Math.fround(0);
  for (let i = 0; i < n; i++) {
    sum = Math.fround(sum + values[i]);
    sumSquares = Math.fround(sumSquares + Math.fround(values[i] * values[i]));
  }
  const naiveVariance = Math.fround(
    (sumSquares - Math.fround(Math.fround(sum * sum) / n)) / (n - 1),
  );
  const naiveError = Math.abs(Math.sqrt(Math.abs(naiveVariance)) - expectedSd) / expectedSd;
  assert.ok(
    naiveError > 0.01,
    `naive f32 sum(x^2) should be visibly wrong here, but was off by only ${naiveError}`,
  );
  ok(
    `Welford sd is exact to <1e-9 relative where naive f32 sum(x^2) is off by ` +
      `${(naiveError * 100).toFixed(0)}%`,
  );
}

{
  const empty = stats(new Float32Array(0), 0);
  assert.equal(empty.n, 0);
  assert.ok(Number.isNaN(empty.mean) && Number.isNaN(empty.sd));
  const single = stats(Float32Array.from([42]), 1);
  assert.equal(single.mean, 42);
  assert.ok(Number.isNaN(single.sd), 'sample sd of one point is undefined, not 0');
  ok('stats on 0 and 1 points returns NaN rather than a fabricated 0');
}

// ---------------------------------------------------------------- SUM series

{
  const metrics = ['Load (MWh)'];
  assert.equal(ruleFor('Load (MWh)').series, 'SUM');
  // area a, hour h -> 100*(a+1) + h
  const data = makeCase(metrics, 3, (area, _metric, hour) => 100 * (area + 1) + hour);
  const out = createScratch(HOURS);
  const series = buildSeries(data, 'Load (MWh)', areas.slice(0, 3), out);
  assert.equal(series.refusal, undefined);
  // hour 0: 100 + 200 + 300; hour 5: 105 + 205 + 305
  assert.equal(series.values[0], 600);
  assert.equal(series.values[5], 615);
  ok('SUM adds the member areas hour by hour');
}

{
  // One area is present but has a hole. The sum must skip the hole rather
  // than return NaN for the whole hour, and an hour with nothing at all must
  // be NaN rather than 0.
  const metrics = ['Load (MWh)'];
  const data = makeCase(metrics, 2, (area, _metric, hour) => {
    if (hour === 0) return NaN; // both areas missing
    if (hour === 1 && area === 1) return NaN; // one area missing
    return 10 * (area + 1);
  });
  const series = buildSeries(data, 'Load (MWh)', areas.slice(0, 2), createScratch(HOURS));
  assert.ok(Number.isNaN(series.values[0]), 'an hour with no data at all must be NaN, not 0');
  assert.equal(series.values[1], 10, 'a partial hour sums what is there');
  assert.equal(series.values[2], 30);
  ok('a NaN in the input neither poisons the hour nor turns no-data into 0');
}

// ---------------------------------------------------------------- MEAN series

{
  const metric = 'Simple Average LMP($/MWh)';
  assert.equal(ruleFor(metric).series, 'MEAN', 'this column is unweighted by definition');
  const data = makeCase([metric], 3, (area) => [10, 20, 60][area]);
  const series = buildSeries(data, metric, areas.slice(0, 3), createScratch(HOURS));
  assert.equal(series.values[0], 30, '(10 + 20 + 60) / 3');
  ok('MEAN is the plain unweighted mean of the member areas');
}

// ---------------------------------------------------------------- WEIGHTED_MEAN

{
  const price = 'Avg LMP Weighted by Load ($/MWh)';
  const weight = 'Load (MWh)';
  const rule = ruleFor(price);
  assert.equal(rule.series, 'WEIGHTED_MEAN');
  assert.equal(rule.weight, weight);

  // 3 areas x 2 hours, by hand:
  //   hour 0  values 10, 20, 30   weights 1, 2, 3
  //           (10*1 + 20*2 + 30*3) / 6 = 140 / 6 = 23.333...
  //   hour 1  values 10, 20, 30   weights 0, 0, 0  -> weight 1: (10+20+30)/3 = 20
  const values = [10, 20, 30];
  const weights = [1, 2, 3];
  const metrics = [price, weight];
  const data = makeCase(metrics, 3, (area, metric, hour) => {
    if (metric === 0) return values[area];
    return hour === 0 ? weights[area] : 0;
  });

  const series = buildSeries(data, price, areas.slice(0, 3), createScratch(HOURS));
  assert.equal(series.refusal, undefined);
  assert.equal(series.weightColumn, weight);
  close(series.values[0], 140 / 6, 1e-5, 'weighted mean');

  // The plain mean would be 20 — close enough to look right, which is the
  // whole problem.
  assert.notEqual(Math.fround(series.values[0]), 20);

  // Zero weights in an hour are like a missing weight column: plain mean,
  // counted and warned.
  close(series.values[1], 20, 1e-5, 'sum(weight) == 0 falls back to the plain mean');
  assert.ok(
    series.warnings.some((w) => w.includes('zero')),
    'zero-weight hours must be reported, not silently dropped',
  );
  ok('WEIGHTED_MEAN matches the hand calculation, and sum(w)==0 falls back to weight 1');
}

{
  // A non-leap Case: Feb 29 is phantom, NaN in every plane. Those 24 hours
  // have no value to weight, so they are NaN and no zero-weight hour; a real
  // hour whose weights sum to zero still is one.
  const price = 'Avg LMP Weighted by Load ($/MWh)';
  const FEB_29 = 59 * 24;
  const phantom = (hour) => hour >= FEB_29 && hour < FEB_29 + 24;
  const build = (zeroAt) =>
    buildSeries(
      makeCase([price, 'Load (MWh)'], 3, (area, metric, hour) => {
        if (phantom(hour)) return NaN;
        if (metric === 0) return [10, 20, 30][area];
        return hour === zeroAt ? 0 : [1, 2, 3][area];
      }),
      price,
      areas.slice(0, 3),
      createScratch(HOURS),
    );
  const clean = build(-1);
  assert.deepEqual(clean.warnings, [], 'a non-leap Case raises no zero-weight warning');
  assert.equal(clean.weightColumn, 'Load (MWh)');
  assert.ok(Number.isNaN(clean.values[FEB_29]), 'a phantom hour is no value, not a plain mean');
  const zeroed = build(5);
  assert.equal(zeroed.warnings.length, 1, zeroed.warnings.join(' | '));
  assert.match(zeroed.warnings[0], /^1 hour\(s\) have a total "Load \(MWh\)" of zero/);
  close(zeroed.values[5], 20, 1e-5, 'the real zero-weight hour is the plain mean');
  ok("a non-leap Case's phantom Feb 29 is skipped, not a zero-weight hour");
}

{
  // An identically-zero weight is judged over the hours that hold data: a
  // phantom Feb 29 does not stop the fall-through to the fallback weight.
  const price = 'RD A. S. Price';
  const rule = ruleFor(price);
  const FEB_29 = 59 * 24;
  const data = makeCase([price, rule.weight, rule.fallbackWeight], 2, (area, metric, hour) => {
    if (hour >= FEB_29 && hour < FEB_29 + 24) return NaN;
    if (metric === 0) return [4, 8][area];
    if (metric === 1) return 0;
    return [1, 3][area];
  });
  const series = buildSeries(data, price, areas.slice(0, 2), createScratch(HOURS));
  assert.equal(series.weightColumn, rule.fallbackWeight);
  ok('a weight zero in every real hour of a non-leap Case still falls through to its fallback');
}

{
  // The weight column is absent (deselected, or a wide single-metric export):
  // weight 1, a warning naming the column, and `weightColumn` left undefined.
  const price = 'Avg LMP Weighted by Load ($/MWh)';
  const values = [10, 20, 30];
  const data = makeCase([price], 3, (area) => values[area]);
  const series = buildSeries(data, price, areas.slice(0, 3), createScratch(HOURS));

  assert.notEqual(series.values, null, 'it plots rather than refusing');
  close(series.values[0], 20, 1e-5, 'the plain mean of 10, 20, 30');
  assert.equal(series.weightColumn, undefined, 'it must not claim to be weighted');
  assert.ok(
    series.warnings.some((w) => w.includes('Load (MWh)') && /weight 1/.test(w)),
    `the warning must name the missing weight column: ${JSON.stringify(series.warnings)}`,
  );
  ok('a weighted-mean column with no weight column falls back to weight 1 and says so');
}

{
  // Fallback weight: the primary weight is identically zero, so the rule's
  // declared fallback is used instead.
  const price = 'RD A. S. Price';
  const rule = ruleFor(price);
  assert.equal(rule.weight, 'RD A. S. Served Amount');
  assert.equal(rule.fallbackWeight, 'RD A. S. Requirement');
  const metrics = [price, rule.weight, rule.fallbackWeight];
  const data = makeCase(metrics, 2, (area, metric) => {
    if (metric === 0) return [4, 8][area]; // price
    if (metric === 1) return 0; // primary weight: identically zero
    return [1, 3][area]; // fallback weight
  });
  const series = buildSeries(data, price, areas.slice(0, 2), createScratch(HOURS));
  assert.equal(series.weightColumn, rule.fallbackWeight);
  close(series.values[0], (4 * 1 + 8 * 3) / 4, 1e-5, 'fallback-weighted mean');
  ok('an identically-zero primary weight falls through to the declared fallback weight');
}

{
  // A single area needs no aggregation, and must not be turned into NaN by a
  // zero weight that is irrelevant when there is nothing to combine.
  const price = 'Avg LMP Weighted by Load ($/MWh)';
  const metrics = [price, 'Load (MWh)'];
  const data = makeCase(metrics, 1, (_area, metric) => (metric === 0 ? 33 : 0));
  const series = buildSeries(data, price, [areas[0]], createScratch(HOURS));
  assert.equal(series.values[0], 33, 'one area is its own series');
  ok('a single-area selection returns the stored plane, zero weight or not');
}

{
  // Absent (case, metric): presence 0, cube NaN. Must be refused up front
  // rather than producing a NaN series that charts as a gap.
  const metrics = ['Load (MWh)'];
  const data = makeCase(metrics, 2, () => 5, [
    [0, 0],
    [1, 0],
  ]);
  const series = buildSeries(data, 'Load (MWh)', areas.slice(0, 2), createScratch(HOURS));
  assert.equal(series.values, null);
  assert.ok(series.refusal.includes('no data'));
  ok('an absent (case, metric) pair is refused via the presence bitmap, not read as NaN');
}

{
  // A retained-but-dropped column must say so differently from one the study
  // never had — that distinction is the point of carrying sourceColumns.
  const data = makeCase(['Load (MWh)'], 1, () => 1);
  data.sourceColumns = ['Load (MWh)', 'CO2 Amt'];
  const dropped = buildSeries(data, 'CO2 Amt', [areas[0]], createScratch(HOURS));
  assert.ok(dropped.refusal.includes('not retained'), dropped.refusal);
  const never = buildSeries(data, 'SO2 Amt', [areas[0]], createScratch(HOURS));
  assert.ok(!never.refusal.includes('not retained'), never.refusal);
  ok('"dropped at load" and "never in this study" produce different refusals');

  // The refusal names the CASE, and the case name reaches the kernel as an
  // argument -- the table it reads has no name on it to fall back to.
  const labelled = buildSeries(
    data,
    'SO2 Amt',
    [areas[0]],
    createScratch(HOURS),
    undefined,
    'Winter Peak',
  );
  assert.ok(labelled.refusal.includes('Winter Peak'), labelled.refusal);
  ok('a refusal names the case from the label the caller passes, not from the table');
}

// ---------------------------------------------------------------- derived ratios
//
// Σ(a/b) ≠ Σa/Σb, so a ratio column must be a WEIGHTED_MEAN weighted by its
// denominator. Both the rule pairing and the kernel's number are checked.
{
  const rules = (await import('../data/area/aggregation-rules.json', { with: { type: 'json' } }))
    .default;
  const divided = rules.columns.filter((column) => column.derived?.op === 'div');
  assert.ok(divided.length > 0, 'expected at least one div-derived column to check');
  for (const column of divided) {
    assert.equal(
      column.series,
      'WEIGHTED_MEAN',
      `${column.canonical}: a per-area ratio summed or plain-averaged across areas is wrong`,
    );
    assert.equal(
      column.weight,
      column.derived.subtrahend,
      `${column.canonical}: the weight must be the denominator, or the collapse is not a ratio of sums`,
    );
  }
  ok(`${divided.length} div-derived column(s) are weighted by their own denominator`);

  // Two areas, deliberately unequal: area 0 is a small plant running flat out,
  // area 1 a large one barely running. The capacity-weighted answer is
  // 900/1100, nowhere near the plain mean of 0.9 and 0.05.
  const RATIO = 'Generation / Installed Capacity';
  const metrics = [RATIO, 'Installed Capacity (MW)', 'Generation (MWh)'];
  const capacity = [100, 1000];
  const generation = [90, 50];
  const data = makeCase(metrics, 2, (area, metric) =>
    metric === 0
      ? generation[area] / capacity[area]
      : metric === 1
        ? capacity[area]
        : generation[area],
  );

  const built = buildSeries(
    data,
    RATIO,
    areas.slice(0, 2),
    createScratch(HOURS),
    createScratch(HOURS),
  );
  assert.equal(built.weightColumn, 'Installed Capacity (MW)');
  close(built.values[0], 140 / 1100, 1e-6, 'grouping ratio must be Sum(gen)/Sum(capacity)');
  assert.ok(
    Math.abs(built.values[0] - (0.9 + 0.05) / 2) > 0.1,
    'and must not be the plain mean of the per-area ratios',
  );
  ok('a derived ratio collapses to Sum(numerator)/Sum(denominator), not the mean of ratios');
}

{
  const hazard = ruleFor('Import Flow(MWh)');
  assert.equal(hazard.intraGroupHazard, true);
  const data = makeCase(['Import Flow(MWh)'], 2, () => 7);
  const series = buildSeries(data, 'Import Flow(MWh)', areas.slice(0, 2), createScratch(HOURS));
  assert.ok(
    series.warnings.some((w) => w.includes('double-counts')),
    'summing a tie flow across both sides double-counts and must say so',
  );
  ok('an intra-group hazard column warns when summed across a grouping');
}

// ---------------------------------------------------------------- mask + gather

{
  const metrics = ['Load (MWh)'];
  const data = makeCase(metrics, 1, (_area, _metric, hour) => (hour === 3 ? NaN : hour));
  const series = buildSeries(data, 'Load (MWh)', [areas[0]], createScratch(HOURS));
  const scratch = createScratch(HOURS);
  const n = applyMask(series.values, maskOf([1, 3, 5, 7]), scratch);
  assert.equal(n, 3, 'the NaN hour must be dropped, not gathered');
  assert.deepEqual(Array.from(scratch.subarray(0, n)), [1, 5, 7]);
  ok('applyMask gathers only kept hours and drops NaN on the way through');
}

// ---------------------------------------------------------------- quantiles

{
  // Hand-sorted: 1..9. n = 9, so p25 sits at index 2 exactly, median at 4,
  // p75 at 6 — no interpolation needed, which is what makes it checkable.
  const buffer = createScratch(HOURS);
  const source = [7, 2, 9, 4, 1, 8, 3, 6, 5];
  source.forEach((value, index) => (buffer[index] = value));
  const q = quantiles(buffer, source.length);
  assert.equal(q.n, 9);
  assert.equal(q.min, 1);
  assert.equal(q.p25, 3);
  assert.equal(q.median, 5);
  assert.equal(q.p75, 7);
  assert.equal(q.max, 9);
  assert.equal(q.outliers, 0);
  assert.equal(q.degenerate, false);
  assert.deepEqual(Array.from(buffer.subarray(0, 9)), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  ok('quantiles on a hand-sorted 9-element array, and one sort leaves it sorted in place');
}

{
  // Interpolated case: 1..4, p25 = 1.75, median = 2.5, p75 = 3.25.
  const buffer = createScratch(HOURS);
  [4, 1, 3, 2].forEach((value, index) => (buffer[index] = value));
  const q = quantiles(buffer, 4);
  close(q.p25, 1.75, 1e-12, 'p25');
  close(q.median, 2.5, 1e-12, 'median');
  close(q.p75, 3.25, 1e-12, 'p75');
  ok('quantiles interpolate between order statistics when the position is fractional');
}

{
  // The all-zero / sparse column shape: p25 = median = p75 = 0 and every
  // real event flagged an outlier. Correct, useless, and looks broken, so it
  // has to be detectable.
  const buffer = createScratch(HOURS);
  for (let i = 0; i < 100; i++) buffer[i] = 0;
  buffer[99] = 500;
  const q = quantiles(buffer, 100);
  assert.equal(q.p25, 0);
  assert.equal(q.median, 0);
  assert.equal(q.p75, 0);
  assert.equal(q.degenerate, true);
  assert.equal(q.outliers, 1);
  assert.equal(q.upperWhisker, 0);
  assert.equal(q.max, 500);
  ok('a sparse column reports degenerate quartiles and its one event as an outlier');
}

{
  const buffer = createScratch(HOURS);
  for (let i = 0; i < 8; i++) buffer[i] = 0;
  assert.equal(isAllZero(buffer, 8), true);
  buffer[3] = -0.000001; // real solver noise: a GridView export carries values this small
  assert.equal(isAllZero(buffer, 8), false, 'tiny negative noise is data, not zero');
  assert.equal(isAllZero(buffer, 0), false, 'no data is not "all zero"');
  ok('isAllZero distinguishes an identically-zero column from one with solver noise');
}

{
  const buffer = createScratch(HOURS);
  [3, 1, 2].forEach((value, index) => (buffer[index] = value));
  const view = sortAsc(buffer, 3);
  assert.equal(view.length, 3, 'sortAsc returns a view of exactly n elements');
  assert.deepEqual(Array.from(view), [1, 2, 3]);
  ok('sortAsc sorts in place through the one call site the radix swap would replace');
}

// ---------------------------------------------------------------- the paradox

{
  // The pooled weighted average is systematically higher than the mean of the
  // per-hour weighted-mean series, because the high-price hours are the
  // high-load hours. Both are correct; they must be labelled, not reconciled.
  const price = 'Avg LMP Weighted by Load ($/MWh)';
  const weight = 'Load (MWh)';
  const metrics = [price, weight];
  //   hour 0: price 10, load 1     hour 1: price 100, load 99
  const data = makeCase(metrics, 2, (area, metric, hour) => {
    if (metric === 0) return hour === 0 ? 10 : 100;
    return hour === 0 ? 1 : 99;
  });
  const series = buildSeries(data, price, areas.slice(0, 2), createScratch(HOURS));
  const mask = maskOf([0, 1]);

  const gathered = createScratch(HOURS);
  const n = applyMask(series.values, mask, gathered);
  const plain = stats(gathered, n).mean;
  const pooled = pooledWeightedMean(series.values, series.weights, mask);

  close(plain, 55, 1e-4, 'mean of the plotted series');
  close(pooled, (10 * 2 + 100 * 198) / 200, 1e-3, 'pooled weighted average');
  assert.ok(pooled > plain, 'the pooled average is the higher of the two, and both are correct');
  ok(
    `the Average paradox reproduces: plotted-series mean ${plain.toFixed(1)} vs pooled ` +
      `weighted average ${pooled.toFixed(1)}`,
  );
}

{
  const mask = maskOf([0]);
  const zeroWeights = new Float32Array(HOURS);
  const series = new Float32Array(HOURS).fill(5);
  assert.ok(
    Number.isNaN(pooledWeightedMean(series, zeroWeights, mask)),
    'a pooled average over zero total weight is undefined, not 0',
  );
  ok('pooledWeightedMean over zero total weight is NaN, not 0');
}

// ---------------------------------------------------------------- a span
//
// A three-year table's plane is every year of the span. Values differ by
// year, so a kernel walking year one alone answers differently.

{
  const YEARS = 3;
  const PLANE = YEARS * HOURS;
  const price = 'Avg LMP Weighted by Load ($/MWh)';
  const weight = 'Load (MWh)';
  const metrics = [price, weight];
  // Year y (0..2): area prices 10, 20, 30 plus 100·y; weights 1, 2, 3 in
  // years 0 and 1, then 3, 2, 1 in year 2.
  const value = (area, metric, year) =>
    metric === 0 ? [10, 20, 30][area] + 100 * year : year < 2 ? area + 1 : 3 - area;
  const cube = new Float32Array(areas.length * metrics.length * PLANE).fill(NaN);
  const presence = new Uint8Array(areas.length * metrics.length);
  for (let area = 0; area < 3; area++) {
    for (let metric = 0; metric < metrics.length; metric++) {
      presence[area * metrics.length + metric] = 1;
      const base = (area * metrics.length + metric) * PLANE;
      for (let hour = 0; hour < PLANE; hour++) {
        cube[base + hour] = value(area, metric, Math.floor(hour / HOURS));
      }
    }
  }
  const data = {
    cube,
    areas,
    metrics,
    presence,
    tou: new Uint8Array(PLANE),
    sourceColumns: metrics,
    firstYear: 2035,
    numYears: YEARS,
  };

  const out = createScratch(PLANE);
  const weightsOut = createScratch(PLANE);
  const series = buildSeries(data, price, areas.slice(0, 3), out, weightsOut);
  assert.equal(series.weightColumn, weight);
  // Years 0 and 1 weight 1, 2, 3: (10 + 40 + 90) / 6 + 100·y. Year 2 weights
  // 3, 2, 1: (30 + 40 + 30) / 6 + 200.
  close(series.values[0], 140 / 6, 1e-4, 'year one, weighted');
  close(series.values[HOURS + 5], 140 / 6 + 100, 1e-4, 'year two, weighted');
  close(series.values[PLANE - 1], 100 / 6 + 200, 1e-4, "the last year's weights, not year one's");
  assert.equal(series.weights[PLANE - 1], 6);

  const mask = new Uint8Array(PLANE).fill(1);
  const pooled = pooledWeightedMean(series.values, series.weights, mask);
  close(pooled, (140 / 6 + (140 / 6 + 100) + (100 / 6 + 200)) / 3, 1e-3, 'pooled over the span');
  ok('a weighted mean over a three-year span weights each year by its own hours');

  const load = buildSeries(data, weight, areas.slice(0, 3), createScratch(PLANE));
  const n = applyMask(load.values, mask, createScratch(PLANE));
  assert.equal(n, PLANE);
  assert.equal(stats(load.values, n).sum, 6 * PLANE, 'a sum of 6 in every hour of every year');
  const single = buildSeries(data, price, [areas[2]], createScratch(PLANE));
  assert.equal(single.values[PLANE - 1], 230, "one area's plane copied to its last year");
  ok('a summed series and a single plane cover every year of the span');
}

{
  // A group's factor: SAMPLE_AREA_1 (+1) and SAMPLE_AREA_2 (-1).
  const pair = ['SAMPLE_AREA_1', 'SAMPLE_AREA_2'];
  const load = 'Load (MWh)';
  const lmp = 'Avg LMP Weighted by Load ($/MWh)';
  const mean = 'Simple Average LMP($/MWh)';
  const metrics = [load, lmp, mean];
  const cube = new Float32Array(2 * metrics.length * HOURS);
  const value = (area, metric) =>
    [
      [1000, 100],
      [100, 50],
      [30, 10],
    ][metric][area];
  for (let area = 0; area < 2; area++) {
    for (let metric = 0; metric < metrics.length; metric++) {
      const start = (area * metrics.length + metric) * HOURS;
      cube.fill(value(area, metric), start, start + HOURS);
    }
  }
  const data = {
    cube,
    areas: pair,
    metrics,
    presence: new Uint8Array(6).fill(1),
    tou: new Uint8Array(HOURS),
    sourceColumns: metrics,
    firstYear: 2035,
    numYears: 1,
  };
  const minus = new Map([
    [pair[0], 1],
    [pair[1], -1],
  ]);
  const alone = new Map([[pair[1], -1]]);
  const plus = new Map(pair.map((name) => [name, 1]));
  const build = (metric, list, signs) =>
    buildSeries(data, metric, list, createScratch(HOURS), createScratch(HOURS), 'Case', signs);

  assert.equal(build(load, pair, minus).values[0], 900, 'a sum subtracts the -1 area');
  assert.equal(build(load, pair).values[0], 1100, 'no signs: every area adds');
  assert.equal(build(load, [pair[1]], alone).values[0], -100, 'a lone -1 area negates its plane');
  assert.equal(build(load, [pair[1]]).values[0], 100, 'and without signs copies it');

  const sentence = (metric) =>
    `"${metric}" is a mean, and this group subtracts an area: a mean weighted by a negative Load (MWh) is not a $/MWh.`;
  assert.equal(
    build(lmp, [pair[1]], alone).refusal,
    sentence(lmp),
    'the one-area shortcut does not skip the refusal',
  );
  assert.equal(build(lmp, pair, minus).values, null);
  assert.equal(build(lmp, pair, minus).refusal, sentence(lmp));
  assert.equal(build(mean, pair, minus).values, null, 'a plain mean refuses too');
  assert.equal(
    build(mean, pair, minus).refusal,
    '"Simple Average LMP($/MWh)" is a mean, and this group subtracts an area: a mean of a difference is not a $/MWh.',
    'a plain mean names no weight',
  );
  assert.match(build(mean, pair, minus).refusal, /^"Simple Average LMP\(\$\/MWh\)" is a mean/);
  assert.notEqual(build(lmp, pair, plus).values, null, 'a weighted group of +1 draws');
  assert.equal(build(lmp, pair, plus).values[0], build(lmp, pair).values[0]);
  ok('a group sum applies each area factor, and a mean that subtracts is refused first');
}

{
  const { groupsRefusal, withheldFromGroups } = await import('../src/tables/area/rules.ts');
  const weighted = 'Avg LMP Weighted by Gen ($/MWh)';
  assert.equal(groupsRefusal(weighted), withheldFromGroups(weighted));
  assert.equal(
    groupsRefusal('Simple Average LMP($/MWh)'),
    'Simple Average LMP($/MWh) is a plain mean, which has no group total, so its groups are not shown.',
  );
  assert.equal(
    groupsRefusal('Frobnicate (zz)'),
    'Frobnicate (zz) has no rule for combining it across areas, so its groups are not shown.',
  );
  ok('a refused variable says what its groups cannot do');
}

console.log(`\n${checks} checks passed`);
