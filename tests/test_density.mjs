// tests/test_density.mjs — the violin's density curve (src/series/density.ts).
//
// A Gaussian kernel density over a fine histogram, Silverman's bandwidth, and
// mass past the real minimum or maximum reflected back in. Checked against a
// direct n x grid reflected kernel sum written here, which shares no code
// with the module.
//
// Run:  node tests/test_density.mjs

import assert from 'node:assert/strict';
import './test_loader.mjs';

const { density, DENSITY_GRID } = await import('../src/series/density.ts');

let passed = 0;
function check(label, fn) {
  fn();
  passed++;
  console.log(`ok - ${label}`);
}

/** A reproducible stream in [0, 1). */
function stream(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
const normal = (next) => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
const sample = (n, make) => Float32Array.from({ length: n }, make);

/** Trapezoid area under the curve over [min, max]. */
function area(curve) {
  const step = (curve.max - curve.min) / (curve.values.length - 1);
  let total = 0;
  for (let i = 1; i < curve.values.length; i++) {
    total += ((curve.values[i - 1] + curve.values[i]) / 2) * step;
  }
  return total;
}

/** Silverman's bandwidth from the sorted values, exactly. */
function silverman(values) {
  const sorted = Float64Array.from(values).sort();
  const n = sorted.length;
  const at = (q) => {
    const position = q * (n - 1);
    const lower = Math.floor(position);
    return (
      sorted[lower] + (position - lower) * ((sorted[Math.ceil(position)] ?? 0) - sorted[lower])
    );
  };
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  const iqr = at(0.75) - at(0.25);
  return 0.9 * (iqr > 0 ? Math.min(sd, iqr / 1.34) : sd) * n ** -0.2;
}

/** The independent oracle: every value against every grid point, mass
 * reflected about both ends (images out to +-3 periods), bandwidth `h`. */
function direct(values, h, grid) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low;
  const out = new Float64Array(grid);
  for (let g = 0; g < grid; g++) {
    const x = low + (span * g) / (grid - 1);
    let total = 0;
    for (const value of values) {
      for (let k = -3; k <= 3; k++) {
        for (const image of [value + 2 * k * span, 2 * low - value + 2 * k * span]) {
          const d = (x - image) / h;
          total += Math.exp(-0.5 * d * d);
        }
      }
    }
    out[g] = total / (values.length * h * Math.sqrt(2 * Math.PI));
  }
  return out;
}

const bell = sample(
  5000,
  (
    (next) => () =>
      50 + 10 * normal(next)
  )(stream(7)),
);

check('the curve runs from the real minimum to the real maximum and integrates to 1', () => {
  const curve = density(bell, bell.length);
  assert.equal(curve.min, Math.min(...bell));
  assert.equal(curve.max, Math.max(...bell));
  assert.equal(curve.values.length, DENSITY_GRID);
  assert.ok(Math.abs(area(curve) - 1) < 0.02, `area ${area(curve)}`);
  for (const value of curve.values) assert.ok(Number.isFinite(value) && value >= 0);
});

check('a uniform sample does not sag at its ends', () => {
  const next = stream(11);
  const flat = sample(20000, () => 100 * next());
  const curve = density(flat, flat.length);
  const middle = curve.values[Math.floor(curve.values.length / 2)];
  for (const end of [curve.values[0], curve.values[curve.values.length - 1]]) {
    assert.ok(Math.abs(end / middle - 1) < 0.1, `end ${end} against middle ${middle}`);
  }
});

check('a column held at its limit keeps its mass at the limit', () => {
  const next = stream(5);
  const held = sample(4000, () => (next() < 0.6 ? 100 : 100 - 40 * next()));
  const curve = density(held, held.length);
  assert.equal(curve.max, 100);
  assert.equal(curve.values.indexOf(Math.max(...curve.values)), curve.values.length - 1);
  assert.ok(Math.abs(area(curve) - 1) < 0.03, `area ${area(curve)}`);
});

check('a bimodal sample shows two peaks', () => {
  const next = stream(3);
  const two = sample(6000, () => (next() < 0.5 ? 20 : 80) + 4 * normal(next));
  const { values } = density(two, two.length);
  const peaks = [];
  for (let i = 1; i < values.length - 1; i++) {
    if (
      values[i] > values[i - 1] &&
      values[i] >= values[i + 1] &&
      values[i] > 0.2 * Math.max(...values)
    ) {
      peaks.push(i);
    }
  }
  assert.equal(peaks.length, 2, peaks.join(','));
  assert.ok(peaks[0] < values.length / 2 && peaks[1] > values.length / 2);
});

check('it matches an independent direct reflected kernel sum', () => {
  const cases = {
    bell: sample(
      1500,
      (
        (next) => () =>
          normal(next)
      )(stream(21)),
    ),
    held: sample(
      1500,
      (
        (next) => () =>
          Math.min(10, 12 * next())
      )(stream(22)),
    ),
    negative: sample(
      1500,
      (
        (next) => () =>
          -40 + 6 * normal(next)
      )(stream(23)),
    ),
  };
  for (const [name, values] of Object.entries(cases)) {
    const curve = density(values, values.length);
    const h = silverman(values);
    assert.ok(
      Math.abs(curve.bandwidth / h - 1) < 0.05,
      `${name}: bandwidth ${curve.bandwidth} vs ${h}`,
    );
    const reference = direct(Array.from(values), curve.bandwidth, curve.values.length);
    const peak = Math.max(...reference);
    for (let i = 0; i < reference.length; i++) {
      assert.ok(
        Math.abs(curve.values[i] - reference[i]) < 0.01 * peak,
        `${name}[${i}]: ${curve.values[i]} vs ${reference[i]}`,
      );
    }
  }
});

check('no curve for fewer than two values or all equal', () => {
  assert.equal(density(Float32Array.of(5), 1), null);
  assert.equal(density(Float32Array.of(5, 5, 5, 5), 4), null);
  assert.equal(density(new Float32Array(0), 0), null);
});

check('two values, a spike, negative values and a huge offset give finite curves', () => {
  const two = density(Float32Array.of(3, 9), 2);
  assert.equal(two.min, 3);
  assert.equal(two.max, 9);
  assert.ok(Math.abs(area(two) - 1) < 0.03, `area ${area(two)}`);
  const next = stream(9);
  const spike = sample(3000, () => (next() < 0.9 ? 0 : 100 * next()));
  for (const values of [
    spike,
    sample(500, () => -next() * 1e6),
    Float64Array.from({ length: 500 }, () => 1e9 + 100 * next()),
  ]) {
    const curve = density(values, values.length);
    assert.ok(curve.values.every((v) => Number.isFinite(v) && v >= 0));
    assert.ok(Number.isFinite(curve.bandwidth) && curve.bandwidth > 0);
  }
  assert.ok(area(density(spike, spike.length)) > 0.95, 'the spike keeps its mass in range');
});

check('a spike anywhere in the range is the widest point, with its mass', () => {
  // An idle battery: most hours at 0, the rest at its limits. 0 falls on a
  // different place between two grid points for each charge limit.
  for (const charge of [-100, -99, -98.5, -98, -97, -60]) {
    const idle = sample(8760, (_, i) => (i % 10 < 6 ? 0 : i % 10 < 8 ? 100 : charge));
    const curve = density(idle, idle.length);
    const top = curve.values.indexOf(Math.max(...curve.values));
    const apart = (curve.max - curve.min) / (curve.values.length - 1);
    assert.ok(Math.abs(curve.min + top * apart) <= apart, `${charge}: peak at ${top}`);
    assert.ok(Math.abs(area(curve) - 1) < 0.03, `${charge}: area ${area(curve)}`);
    // Its quartiles are both 0, so the spread is the sd's.
    const h = silverman(idle);
    assert.ok(Math.abs(curve.bandwidth / h - 1) < 0.05, `${charge}: ${curve.bandwidth} vs ${h}`);
  }
  // A far outlier stretches the range until the bell is finer than the grid.
  for (const far of [5000, 5037, 5081]) {
    const stretched = Float32Array.from([...bell, far]);
    const total = area(density(stretched, stretched.length));
    assert.ok(Math.abs(total - 1) < 0.03, `${far}: area ${total}`);
  }
});

check('only the first n values count, in any order, and it is deterministic', () => {
  const values = Float32Array.from([9, 1, 5, 3, 7, 2, 8, 100000]);
  const first = density(values, 7);
  assert.equal(first.max, 9);
  const reversed = density(Float32Array.from([8, 2, 7, 3, 5, 1, 9]), 7);
  assert.deepEqual(Array.from(first.values), Array.from(reversed.values));
  assert.deepEqual(Array.from(density(values, 7).values), Array.from(first.values));
});

console.log(`\n${passed} checks passed`);
