/**
 * A deliberately small semver comparator + range check — enough for bundle
 * versions and `requires.ladan`, without pulling in a dependency for the two
 * questions we actually ask: "is this manifest newer than the installed one?"
 * and "does this build satisfy the bundle's floor?".
 *
 * Supported range syntax: `>=x.y.z`, `>x.y.z`, `<=x.y.z`, `<x.y.z`, `^x.y.z`,
 * `~x.y.z`, a bare `x.y.z` (exact), and space-separated conjunctions
 * (`>=1.2.0 <2.0.0`). Anything else is treated as unsatisfiable rather than
 * silently accepted — a range we cannot read is not a range we may guess at.
 */
import { isDevBuild } from "@/lib/version";

export type Semver = { major: number; minor: number; patch: number; prerelease: string | null };

export function parseSemver(value: string): Semver | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ?? null,
  };
}

/** -1 / 0 / 1. A prerelease sorts BELOW its release (1.0.0-rc < 1.0.0). */
export function compareSemver(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

/** Whether `candidate` is strictly newer than `installed`. Unparseable ⇒ false. */
export function isNewerVersion(candidate: string, installed: string): boolean {
  const a = parseSemver(candidate);
  const b = parseSemver(installed);
  return a !== null && b !== null && compareSemver(a, b) > 0;
}

function satisfiesClause(version: Semver, clause: string): boolean {
  const m = /^(>=|<=|>|<|\^|~|=)?\s*(.+)$/.exec(clause.trim());
  if (!m) return false;
  const target = parseSemver(m[2]!);
  if (!target) return false;
  const cmp = compareSemver(version, target);
  switch (m[1]) {
    case ">=":
      return cmp >= 0;
    case ">":
      return cmp > 0;
    case "<=":
      return cmp <= 0;
    case "<":
      return cmp < 0;
    case "^":
      // Caret: same left-most non-zero component.
      if (target.major > 0) return cmp >= 0 && version.major === target.major;
      if (target.minor > 0) {
        return cmp >= 0 && version.major === 0 && version.minor === target.minor;
      }
      return cmp >= 0 && version.major === 0 && version.minor === 0;
    case "~":
      return cmp >= 0 && version.major === target.major && version.minor === target.minor;
    default:
      return cmp === 0;
  }
}

/**
 * Whether `version` satisfies `range`. A development build (`0.0.0`) satisfies
 * everything: a version gate on a checkout would refuse every bundle for no
 * reason.
 */
export function satisfiesRange(version: string, range: string): boolean {
  if (isDevBuild && version === "0.0.0") return true;
  const parsed = parseSemver(version);
  if (!parsed) return false;
  const clauses = range.trim().split(/\s+/).filter(Boolean);
  return clauses.length > 0 && clauses.every((clause) => satisfiesClause(parsed, clause));
}
