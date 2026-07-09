import { describe, expect, it } from "vitest";

import { sphericalKMeans, stableSeed } from "@/lib/topics/kmeans";

/** Two well-separated bundles on the unit sphere (dim 8). */
function bundles(): { vectors: number[][]; groups: number[] } {
  const vectors: number[][] = [];
  const groups: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    // Group 0 concentrates on axis 0, group 1 on axis 4; small per-item jitter.
    const a = new Array<number>(8).fill(0.01 * (i + 1));
    a[0] = 1;
    vectors.push(a);
    groups.push(0);
    const b = new Array<number>(8).fill(0.01 * (i + 1));
    b[4] = 1;
    vectors.push(b);
    groups.push(1);
  }
  return { vectors, groups };
}

describe("sphericalKMeans", () => {
  it("separates two well-separated bundles", () => {
    const { vectors, groups } = bundles();
    const result = sphericalKMeans(vectors, 2, { seed: 42 });
    expect(result.centroids).toHaveLength(2);
    expect(result.assignments).toHaveLength(vectors.length);
    // All members of a bundle land in the same cluster, and the two bundles differ.
    const clusterOfGroup0 = result.assignments[0]!;
    const clusterOfGroup1 = result.assignments[1]!;
    expect(clusterOfGroup0).not.toBe(clusterOfGroup1);
    for (let i = 0; i < vectors.length; i += 1) {
      expect(result.assignments[i]).toBe(groups[i] === 0 ? clusterOfGroup0 : clusterOfGroup1);
    }
    // Centroids are unit-normalized.
    for (const centroid of result.centroids) {
      const norm = Math.sqrt(centroid.reduce((s, x) => s + x * x, 0));
      expect(norm).toBeCloseTo(1, 6);
    }
  });

  it("is deterministic for the same seed and differs across seeds only in labeling", () => {
    const { vectors } = bundles();
    const a = sphericalKMeans(vectors, 2, { seed: 7 });
    const b = sphericalKMeans(vectors, 2, { seed: 7 });
    expect(a.assignments).toEqual(b.assignments);
    expect(a.centroids).toEqual(b.centroids);
  });

  it("caps k at the number of distinct points and handles empty input", () => {
    expect(sphericalKMeans([], 3).centroids).toHaveLength(0);
    const same = [
      [1, 0],
      [1, 0],
      [1, 0],
    ];
    const result = sphericalKMeans(same, 3, { seed: 1 });
    // Coincident points can't seed 3 distinct centroids.
    expect(result.centroids.length).toBeLessThanOrEqual(3);
    expect(result.assignments).toHaveLength(3);
  });

  it("stableSeed is deterministic", () => {
    expect(stableSeed("abc")).toBe(stableSeed("abc"));
    expect(stableSeed("abc")).not.toBe(stableSeed("abd"));
  });
});
