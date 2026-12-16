// src/series/density.ts
//
// The density curve a violin is drawn from: a Gaussian kernel density over a
// fine histogram of one box's values, on an evenly spaced grid from the
// data's real minimum to its real maximum.
//
// Rejected: a kernel sum over every value at every grid point, which costs
// n x grid per box. Values are binned once (O(n)); the grid reads the bins.
//
// Mass the kernel would put past the minimum or maximum is reflected back in,
// so the curve ends at the extremes that occurred and never shows a value
// that did not, and a column sitting at a hard limit for many hours does not
// sag there. Every value is binned linearly onto nodes that include the
// minimum and maximum themselves, so a reflection is exact about them.

/** Grid points a curve is read at. */
export const DENSITY_GRID = 96;
/** Histogram nodes the values are binned onto. */
const NODES = 513;
/** A kernel is dropped past this many bandwidths. */
const REACH = 4.5;

export interface Density {
  /** The data's least and greatest value: the curve's two ends. */
  readonly min: number;
  readonly max: number;
  /** Silverman's bandwidth, raised to the grid's spacing where the data is
   * finer than the curve can show. */
  readonly bandwidth: number;
  /** Density at `min + (max - min) * i / (values.length - 1)`; integrates
   * to 1 over [min, max]. Finite and never negative. */
  readonly values: Float64Array;
}

/**
 * The curve of the first `n` of `values`, or null when there is none to
 * draw: fewer than two values, or all equal. Order does not matter.
 */
export function density(
  values: ArrayLike<number>,
  n: number,
  grid: number = DENSITY_GRID,
): Density | null {
  let low = Infinity;
  let high = -Infinity;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const value = values[i];
    if (!Number.isFinite(value)) continue;
    count++;
    if (value < low) low = value;
    if (value > high) high = value;
  }
  if (count < 2 || !(high > low)) return null;

  const span = high - low;
  const step = span / (NODES - 1);
  const weight = new Float64Array(NODES);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const value = values[i];
    if (!Number.isFinite(value)) continue;
    sum += value;
    const at = (value - low) / step;
    const node = Math.min(NODES - 2, Math.floor(at));
    const into = at - node;
    weight[node] += 1 - into;
    weight[node + 1] += into;
  }
  const mean = sum / count;
  let squares = 0;
  for (let i = 0; i < n; i++) {
    const value = values[i];
    if (Number.isFinite(value)) squares += (value - mean) * (value - mean);
  }
  const sd = Math.sqrt(squares / (count - 1));

  // The quartiles read off the histogram, to within one node's width.
  const at = (fraction: number): number => {
    const target = fraction * count;
    let seen = 0;
    for (let node = 0; node < NODES; node++) {
      if (seen + weight[node] >= target && weight[node] > 0) {
        const into = (target - seen) / weight[node];
        return low + (node - 0.5 + into) * step;
      }
      seen += weight[node];
    }
    return high;
  };
  const iqr = at(0.75) - at(0.25);
  // Half the hours at one value leave both quartiles in the two nodes it was
  // binned onto: that is an IQR of 0, which says nothing about the spread.
  const spread = iqr > 2 * step ? Math.min(sd, iqr / 1.34) : sd;
  // Never finer than the grid: a spike between two grid points would be read
  // off the kernel's tail and the commonest value would all but vanish.
  const apart = span / (grid - 1);
  const bandwidth = Math.max(apart, 0.9 * spread * Math.pow(count, -0.2));

  // Each occupied node is a point of mass at `u` above the minimum, mirrored
  // at both ends: images at +-u + 2kL for every whole period of the
  // reflection that the kernel's reach touches. Each image visits only the
  // grid points within its reach.
  const reach = REACH * bandwidth;
  const periods = Math.floor(reach / (2 * span)) + 1;
  const curve = new Float64Array(grid);
  const scale = 1 / (bandwidth * Math.sqrt(2 * Math.PI) * count);
  const add = (centre: number, mass: number): void => {
    const last = Math.min(grid - 1, Math.floor((centre + reach) / apart));
    for (let g = Math.max(0, Math.ceil((centre - reach) / apart)); g <= last; g++) {
      const d = (g * apart - centre) / bandwidth;
      curve[g] += mass * Math.exp(-0.5 * d * d);
    }
  };
  for (let node = 0; node < NODES; node++) {
    if (weight[node] === 0) continue;
    const u = node * step;
    for (let k = -periods; k <= periods; k++) {
      add(2 * k * span + u, weight[node] * scale);
      add(2 * k * span - u, weight[node] * scale);
    }
  }
  return { min: low, max: high, bandwidth, values: curve };
}
