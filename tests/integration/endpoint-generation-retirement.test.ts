/**
 * The destructive migration's guard, and what it costs.
 *
 * `0166` drops `mcp_server`, but refuses while any endpoint row remains: a
 * surviving row is an endpoint someone built deliberately, and dropping it
 * silently would cut off a live integration. That refusal is the only thing
 * standing between an upgrade and a severed delivery, and nothing exercised it.
 *
 * The second half is about the cost the guard does NOT cover: adopting a
 * delivery preserves its access but not its CONFIGURATION, because the derived
 * runtime surface has no per-endpoint parameters. `scripts/preflight-endpoint-policy.ts`
 * is what makes that loss visible before an operator upgrades into it, so the
 * disposition table is pinned here against a fixture carrying every old
 * parameter.
 *
 * Source: drizzle/migrations/0166_endpoint_generation_retired.sql,
 * docs/runtime-endpoint.md.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

const MIGRATION = readFileSync(
  new URL("../../drizzle/migrations/0166_endpoint_generation_retired.sql", import.meta.url),
  "utf8",
);

/**
 * The migration as the runner executes it: `--> statement-breakpoint` splits
 * the file into the statements applied in order.
 */
function statements(): string[] {
  return MIGRATION.split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * A stand-in `mcp_server` — this release deleted the real table, so the guard
 * can only be exercised against a table shaped like the one it will meet on an
 * un-upgraded deployment.
 */
async function createLegacyTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "mcp_server" (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug text NOT NULL,
      name text NOT NULL,
      template_id text NOT NULL,
      parameters jsonb,
      dcat jsonb
    )
  `);
}

async function dropLegacyTable(): Promise<void> {
  await db.execute(sql`DROP TABLE IF EXISTS "mcp_server"`);
}

/** Every parameter the deleted templates could carry, on one endpoint. */
const FULL_PARAMETERS = {
  collections: ["handbok"],
  result_ui: true,
  rerank_model_id: "11111111-1111-4111-8111-111111111111",
  authority_floor: "approved",
  no_mix: true,
  enable_deep_retrieve: true,
  judge_model_id: "22222222-2222-4222-8222-222222222222",
  deep_retrieve_rerank_model_id: "33333333-3333-4333-8333-333333333333",
  enable_overview: true,
  overview_model_id: "44444444-4444-4444-8444-444444444444",
  overview_rerank_model_id: "55555555-5555-4555-8555-555555555555",
  overview_groundedness_model_id: "66666666-6666-4666-8666-666666666666",
  enable_deep_research: true,
  research_model_id: "77777777-7777-4777-8777-777777777777",
  research_groundedness_model_id: "88888888-8888-4888-8888-888888888888",
  groundedness_sample_percent: 40,
  enable_file_upload: true,
  file_embedding_model_id: "99999999-9999-4999-8999-999999999999",
  file_completion_model_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  file_groundedness_model_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  transcription_model_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  file_ttl_hours: 48,
  max_files_per_session: 50,
  skip_session_check: true,
};

afterEach(async () => {
  await dropLegacyTable();
});

describe("migration 0166 — the drop guard", () => {
  it("REFUSES while any endpoint row remains, naming the fix", async () => {
    await createLegacyTable();
    await db.execute(sql`
      INSERT INTO "mcp_server" (slug, name, template_id, parameters)
      VALUES ('bygglov', 'Bygglov', 'knowledge', ${JSON.stringify(FULL_PARAMETERS)}::jsonb)
    `);

    const [guard] = statements();
    // Drizzle wraps the driver error, so the RAISE message lives on the cause —
    // assert against the whole chain rather than the wrapper's own text.
    const raised = await db
      .execute(sql.raw(guard!))
      .then(() => null)
      .catch((err: unknown) => {
        const parts: string[] = [];
        for (let e: unknown = err; e instanceof Error; e = e.cause) parts.push(e.message);
        return parts.join(" | ");
      });
    expect(raised).toMatch(/1 mcp_server row\(s\) remain/);
    expect(raised).toMatch(/adopt the deliveries/);

    // The guard aborted BEFORE the drop: the table (and the endpoint) survive,
    // which is the whole point — a refused upgrade must leave the deployment
    // exactly as it was.
    const still = await db.execute(sql`SELECT count(*)::int AS n FROM "mcp_server"`);
    expect((still as unknown as { n: number }[])[0]!.n).toBe(1);
  });

  it("drops the table once the endpoints are gone", async () => {
    await createLegacyTable();
    for (const statement of statements()) {
      await db.execute(sql.raw(statement));
    }
    const gone = await db.execute(sql`SELECT to_regclass('public.mcp_server') IS NULL AS dropped`);
    expect((gone as unknown as { dropped: boolean }[])[0]!.dropped).toBe(true);
  });
});

describe("the preflight names every parameter that will not survive", () => {
  it("maps each old parameter to its disposition, and flags the retired ones", async () => {
    await createLegacyTable();
    await db.execute(sql`
      INSERT INTO "mcp_server" (slug, name, template_id, parameters, dcat)
      VALUES ('bygglov', 'Bygglov', 'knowledge', ${JSON.stringify(FULL_PARAMETERS)}::jsonb, '{"enabled":true}'::jsonb)
    `);

    const { spawnSync } = await import("node:child_process");
    const run = spawnSync("bun", ["run", "scripts/preflight-endpoint-policy.ts"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: process.env,
    });
    const out = `${run.stdout}${run.stderr}`;

    // Non-zero exit so a deploy pipeline can gate on it.
    expect(run.status).toBe(1);
    expect(out).toContain("bygglov");

    // Every carried setting names the field that replaces it…
    expect(out).toMatch(/rerank_model_id.*runtime policy: rerank/);
    expect(out).toMatch(/authority_floor.*runtime policy: authorityFloor/);
    expect(out).toMatch(/groundedness_sample_percent.*runtime policy: groundednessSamplePercent/);
    expect(out).toMatch(/transcription_model_id.*runtime policy: transcription/);
    expect(out).toMatch(/result_ui.*runtime policy: resultUi/);
    expect(out).toMatch(/dcat.*service\.dcat/);

    // …the per-tool ones say so, because v1 policy is service-level…
    expect(out).toMatch(/overview_model_id.*not per-tool/);
    expect(out).toMatch(/deep_retrieve_rerank_model_id.*not per-tool/);

    // …and the ones with no replacement are called retired, not quietly dropped.
    expect(out).toMatch(/file_ttl_hours.*RETIRED/);
    expect(out).toMatch(/max_files_per_session.*RETIRED/);
    expect(out).toMatch(/skip_session_check.*RETIRED/);

    // Derived settings are not reported as losses — nothing to re-declare.
    expect(out).not.toMatch(/enable_overview.*RETIRED/);
    expect(out).not.toMatch(/file_embedding_model_id.*RETIRED/);
  });

  it("exits clean when no endpoint carries configuration", async () => {
    await createLegacyTable();
    await db.execute(sql`
      INSERT INTO "mcp_server" (slug, name, template_id, parameters)
      VALUES ('enkel', 'Enkel', 'dataportal', '{}'::jsonb)
    `);
    const { spawnSync } = await import("node:child_process");
    const run = spawnSync("bun", ["run", "scripts/preflight-endpoint-policy.ts"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: process.env,
    });
    expect(run.status).toBe(0);
    expect(`${run.stdout}`).toContain("Safe to upgrade");
  });
});
