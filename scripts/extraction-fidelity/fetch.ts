/**
 * (Re)download the fixture corpus from the URLs in urls.ts into ./fixtures.
 *
 * Fixtures are committed so the harness runs offline and deterministically, but
 * this lets you refresh them or pull a newly-added URL. Uses native fetch (same
 * posture as src/lib/crawler's robots/sitemap fetchers).
 *
 * Run: `bun run extraction:fidelity:fetch`
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FIXTURE_URLS } from "./urls";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures");
const UA = "Mozilla/5.0 (compatible; LadanExtractionFidelity/1.0)";

async function main() {
  mkdirSync(FIXTURES, { recursive: true });
  const entries = Object.entries(FIXTURE_URLS);
  console.log(`Fetching ${entries.length} fixtures...\n`);
  for (const [file, url] of entries) {
    try {
      const res = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow" });
      const html = await res.text();
      if (!res.ok || html.length < 1000) {
        console.warn(`  SKIP ${file}  (HTTP ${res.status}, ${html.length} bytes) <- ${url}`);
        continue;
      }
      writeFileSync(join(FIXTURES, file), html);
      console.log(`  ok   ${file}  (${html.length.toLocaleString()} bytes)`);
    } catch (err) {
      console.warn(`  FAIL ${file}  <- ${url}: ${(err as Error).message}`);
    }
  }
  console.log("\nDone. Run `bun run extraction:fidelity` to compare.");
}

main();
