/**
 * Spherical k-means for topic clustering — pure TS, no dependencies, so it
 * lives in the fast unit lane. Vectors are unit-normalized and compared by
 * dot product (≡ cosine on the unit sphere); init is k-means++ with a seeded
 * PRNG so a re-mine over unchanged data converges to the same clusters.
 */

export type KMeansResult = {
  /** Unit-normalized cluster centroids. */
  centroids: number[][];
  /** Cluster index per input vector. */
  assignments: number[];
};

/** Deterministic 32-bit PRNG (mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over a string — turns e.g. a collection id into a stable seed. */
export function stableSeed(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function normalize(v: number[]): number[] {
  let sum = 0;
  for (const x of v) sum += x * x;
  const norm = Math.sqrt(sum);
  if (norm === 0) return v.slice();
  return v.map((x) => x / norm);
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i]! * b[i]!;
  return s;
}

export function sphericalKMeans(
  vectors: number[][],
  k: number,
  opts: { iterations?: number; seed?: number } = {},
): KMeansResult {
  const n = vectors.length;
  if (n === 0) return { centroids: [], assignments: [] };
  const clusters = Math.max(1, Math.min(k, n));
  const iterations = opts.iterations ?? 10;
  const rand = mulberry32(opts.seed ?? 1);
  const unit = vectors.map(normalize);

  // k-means++ seeding on cosine distance (1 - dot).
  const centroids: number[][] = [unit[Math.floor(rand() * n)]!.slice()];
  const minDist = new Array<number>(n).fill(Infinity);
  while (centroids.length < clusters) {
    const latest = centroids[centroids.length - 1]!;
    let total = 0;
    for (let i = 0; i < n; i += 1) {
      const d = Math.max(0, 1 - dot(unit[i]!, latest));
      if (d < minDist[i]!) minDist[i] = d;
      total += minDist[i]!;
    }
    if (total === 0) {
      // Every point coincides with a centroid — no more distinct seeds exist.
      break;
    }
    let target = rand() * total;
    let pick = n - 1;
    for (let i = 0; i < n; i += 1) {
      target -= minDist[i]!;
      if (target <= 0) {
        pick = i;
        break;
      }
    }
    centroids.push(unit[pick]!.slice());
  }

  const kEff = centroids.length;
  const assignments = new Array<number>(n).fill(0);
  for (let iter = 0; iter < iterations; iter += 1) {
    let moved = false;
    // Assign to the most-similar centroid.
    for (let i = 0; i < n; i += 1) {
      let best = 0;
      let bestSim = -Infinity;
      for (let c = 0; c < kEff; c += 1) {
        const sim = dot(unit[i]!, centroids[c]!);
        if (sim > bestSim) {
          bestSim = sim;
          best = c;
        }
      }
      if (assignments[i] !== best) {
        assignments[i] = best;
        moved = true;
      }
    }
    if (!moved && iter > 0) break;
    // Recompute centroids as the normalized member mean; an emptied cluster is
    // re-seeded on the point farthest from its current assignment's centroid.
    const dim = unit[0]!.length;
    const sums = Array.from({ length: kEff }, () => new Array<number>(dim).fill(0));
    const counts = new Array<number>(kEff).fill(0);
    for (let i = 0; i < n; i += 1) {
      const c = assignments[i]!;
      counts[c] = (counts[c] ?? 0) + 1;
      const s = sums[c]!;
      const v = unit[i]!;
      for (let d = 0; d < dim; d += 1) s[d]! += v[d]!;
    }
    for (let c = 0; c < kEff; c += 1) {
      if (counts[c]! > 0) {
        centroids[c] = normalize(sums[c]!);
      } else {
        let farthest = 0;
        let worst = Infinity;
        for (let i = 0; i < n; i += 1) {
          const sim = dot(unit[i]!, centroids[assignments[i]!]!);
          if (sim < worst) {
            worst = sim;
            farthest = i;
          }
        }
        centroids[c] = unit[farthest]!.slice();
      }
    }
  }

  return { centroids, assignments };
}
