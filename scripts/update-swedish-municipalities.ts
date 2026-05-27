#!/usr/bin/env bun
/**
 * Refresh `data/swedish-municipalities.json` from the public SKL dataset
 * AND verify which Open ePlatform portal (if any) each municipality
 * actually exposes.
 *
 * Two-phase:
 *   1. Fetch SKL → muni list (name, city, website, etc.).
 *   2. For each muni: generate 4 portal-subdomain candidates (stellan's
 *      frequency-ordered list) and probe them in parallel. Each candidate
 *      that returns 2xx HTML with an Open ePlatform / Nordic Peak
 *      fingerprint (meta tag or `flowtype_` section) is recorded under
 *      `verifiedPortals`. The UI prefers these over raw candidates so a
 *      muni like Sundsvall (which uses `e-tjanster.*`, not the
 *      most-common `sjalvservice.*`) gets the right default URL.
 *
 * Run with `bun run update:municipalities`. Output is committed to the
 * repo so the app can read it at request time without a network hop.
 */
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { probePortal } from "../src/lib/crawler/open-eplatform/parser";

const SKL_URL = "https://catalog.skl.se/rowstore/dataset/ed60ba69-f267-4b63-9f62-840342ba29f6/json";

type SklRow = {
  namn?: string;
  ort?: string;
  webbadress?: string;
  "e-post"?: string;
  telefon?: string;
  postnr?: string;
  "postadress 1"?: string;
  länstillhörighet?: string;
  "läns-/kommunkod"?: string;
  organisationsnummer?: string;
};

type Municipality = {
  name: string;
  city: string;
  domain: string | null;
  email: string | null;
  phone: string | null;
  postalAddress: string | null;
  region: string | null;
  orgNumber: string | null;
  portalCandidates: string[];
  verifiedPortals: string[];
};

// Stellan's deployment-frequency-ordered list of Open ePlatform subdomains.
// The probe runs in this order; the resulting `verifiedPortals` preserves
// it so the UI's first pick stays consistent across runs.
const PORTAL_PREFIXES = ["sjalvservice", "e-tjanster", "minasidor", "etjanster"];
const PROBE_TIMEOUT_MS = 8_000;
const PROBE_CONCURRENCY = 12;
const USER_AGENT =
  "eneo-knowledge/update-municipalities (+https://github.com/Oddly-Even/eneo-knowledge)";

function extractDomain(websiteUrl: string | undefined): string | null {
  if (!websiteUrl) return null;
  try {
    const u = new URL(websiteUrl.startsWith("http") ? websiteUrl : `https://${websiteUrl}`);
    return u.hostname.replace(/^www\./i, "") || null;
  } catch {
    return null;
  }
}

function portalCandidates(domain: string | null): string[] {
  if (!domain) return [];
  return PORTAL_PREFIXES.map((prefix) => `https://${prefix}.${domain}`);
}

function shortName(raw: string): string {
  return raw.replace(/\s+(kommun|stad)$/i, "").trim();
}

function titleCase(raw: string): string {
  return raw
    .toLowerCase()
    .split(/(\s|-)/)
    .map((part) =>
      part.length > 0 && /[a-zåäö]/.test(part[0]!) ? part[0]!.toUpperCase() + part.slice(1) : part,
    )
    .join("");
}

/**
 * Probe one URL. Resolves to true iff the URL serves HTML that looks like
 * an Open ePlatform portal — checks the same fingerprints `probePortal`
 * uses at crawl time, so a verified URL is one the crawler will actually
 * be willing to index.
 *
 * Any failure (DNS, timeout, non-2xx, wrong content) maps to false. We
 * deliberately don't surface the reason — the script's output is intended
 * for UI defaults, not diagnostics.
 */
async function isOpenEplatformPortal(url: string): Promise<boolean> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
    });
    if (!res.ok) return false;
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.toLowerCase().includes("html")) return false;
    const html = await res.text();
    return probePortal(html).isOpenEplatform;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verify candidates for one muni in series — within one muni the four
 * subdomains share the same authoritative DNS and probably the same
 * origin, so parallelism doesn't help and being polite matters more than
 * speed.
 */
async function verifyCandidates(candidates: string[]): Promise<string[]> {
  const verified: string[] = [];
  for (const url of candidates) {
    const ok = await isOpenEplatformPortal(url);
    if (ok) verified.push(url);
  }
  return verified;
}

/**
 * Tiny semaphore — caps concurrency to N munis at once. Bun has no
 * built-in pool primitive, and pulling in p-limit for one script is
 * overkill.
 */
async function withPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
  return results;
}

async function fetchSklRows(): Promise<SklRow[]> {
  const all: SklRow[] = [];
  let offset = 0;
  const limit = 500;
  for (let i = 0; i < 50; i++) {
    const url = `${SKL_URL}?_limit=${limit}&_offset=${offset}`;
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`SKL fetch failed: HTTP ${res.status} on ${url}`);
    const body = (await res.json()) as { results?: SklRow[] };
    const rows = body.results ?? [];
    if (rows.length === 0) break;
    all.push(...rows);
    if (rows.length < limit) break;
    offset += limit;
  }
  return all;
}

async function main(): Promise<void> {
  const skipVerify = process.argv.includes("--skip-verify");

  console.log("fetching SKL dataset…");
  const sklRows = await fetchSklRows();
  console.log(`  got ${sklRows.length} rows`);

  // First pass: SKL → muni records with bare candidate list.
  const munis: Municipality[] = sklRows
    .map((row): Municipality | null => {
      const rawName = (row.namn ?? "").trim();
      if (!rawName) return null;
      const domain = extractDomain(row.webbadress);
      return {
        name: shortName(rawName),
        city: titleCase((row.ort ?? "").trim()),
        domain,
        email: (row["e-post"] ?? "").trim() || null,
        phone: (row.telefon ?? "").trim() || null,
        postalAddress: (row["postadress 1"] ?? "").trim() || null,
        region: (row.länstillhörighet ?? "").trim() || null,
        orgNumber: (row.organisationsnummer ?? "").trim() || null,
        portalCandidates: portalCandidates(domain),
        verifiedPortals: [],
      };
    })
    .filter((row): row is Municipality => row !== null);

  if (skipVerify) {
    console.log("--skip-verify: leaving verifiedPortals empty");
  } else {
    console.log(
      `probing portals for ${munis.length} municipalities (concurrency=${PROBE_CONCURRENCY})…`,
    );
    let completed = 0;
    let hit = 0;
    await withPool(munis, PROBE_CONCURRENCY, async (m) => {
      m.verifiedPortals = await verifyCandidates(m.portalCandidates);
      completed += 1;
      if (m.verifiedPortals.length > 0) hit += 1;
      // Periodic progress so a long run doesn't look hung.
      if (completed % 25 === 0 || completed === munis.length) {
        console.log(`  ${completed}/${munis.length} probed, ${hit} verified so far`);
      }
    });
  }

  munis.sort((a, b) => a.name.localeCompare(b.name, "sv"));

  const payload = {
    $schema:
      "Generated by scripts/update-swedish-municipalities.ts from the SKL public dataset. Edit by re-running `bun run update:municipalities` — manual edits will be overwritten.",
    generatedAt: new Date().toISOString(),
    source: SKL_URL,
    municipalities: munis,
  };

  const outPath = resolve(import.meta.dir, "..", "data", "swedish-municipalities.json");
  await writeFile(outPath, JSON.stringify(payload, null, 2) + "\n", "utf8");

  const verifiedTotal = munis.filter((m) => m.verifiedPortals.length > 0).length;
  console.log(
    `wrote ${munis.length} municipalities (${verifiedTotal} with a verified Open ePlatform portal) → ${outPath}`,
  );
}

await main();
