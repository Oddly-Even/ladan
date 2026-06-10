/**
 * `POST /api/public-chat/[slug]/session` — the mint route's Turnstile contract
 * that external embedders (e.g. the marketing site's ChatDemo) rely on:
 *
 *   - no Turnstile on the endpoint ⇒ plain mint;
 *   - opted in ⇒ missing/rejected token gets 403 with `turnstileSitekey` in
 *     the body (so the client can render the widget and retry), a verified
 *     token mints;
 *   - opted in but deployment keys gone ⇒ fail closed (503).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { completionEndpoint } from "@/lib/db/schema";
import { _resetConfigCache } from "@/lib/config";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCompletionEndpoint } from "@/lib/completion-endpoints/store";
import { closeQueueConnections } from "@/lib/queue/queues";
import { POST } from "@/app/api/public-chat/[slug]/session/route";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE completion_endpoint, api_key, api_key_collection, completion_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  _resetConfigCache();
});

async function fixtureEndpoint(turnstileEnabled: boolean) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Session test",
    apiKey: "sk-test-XXXX",
  });
  const completion = await createCompletionModel({
    name: "Chat model",
    providerCredentialId: cred.id,
    modelName: "gpt-test",
  });
  const ep = await createCompletionEndpoint({
    slug: "mint",
    name: "Mint chat",
    completionModelId: completion.id,
  });
  if (turnstileEnabled) {
    // Set the flag directly — the store guard would demand the env, and these
    // tests also cover the keys-removed-after-enabling state.
    await db
      .update(completionEndpoint)
      .set({ turnstileEnabled: true })
      .where(eq(completionEndpoint.id, ep.id));
  }
  return ep;
}

function mint(body: unknown) {
  return POST(
    new Request("http://localhost/api/public-chat/mint/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ slug: "mint" }) },
  );
}

function stubTurnstileEnv() {
  vi.stubEnv("TURNSTILE_SITE_KEY", "0xsite");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "0xsecret");
  _resetConfigCache();
}

describe("public-chat session mint", () => {
  it("mints without Turnstile when the endpoint has not opted in", async () => {
    await fixtureEndpoint(false);
    const res = await mint({});
    expect(res.status).toBe(200);
    const data = (await res.json()) as { token: string; expiresAt: number };
    expect(data.token).toBeTruthy();
    expect(data.expiresAt).toBeGreaterThan(Date.now());
  });

  it("403s with the sitekey when opted in and no token is presented", async () => {
    await fixtureEndpoint(true);
    stubTurnstileEnv();
    const res = await mint({});
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "human verification required",
      turnstileSitekey: "0xsite",
    });
  });

  it("mints when siteverify accepts the token, 403s when it rejects", async () => {
    await fixtureEndpoint(true);
    stubTurnstileEnv();
    let accept = true;
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ success: accept }), {
          headers: { "content-type": "application/json" },
        }),
    );

    const ok = await mint({ turnstileToken: "solved" });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { token: string }).token).toBeTruthy();

    accept = false;
    const rejected = await mint({ turnstileToken: "stale" });
    expect(rejected.status).toBe(403);
    expect(((await rejected.json()) as { turnstileSitekey: string }).turnstileSitekey).toBe(
      "0xsite",
    );
  });

  it("fails closed (503) when opted in but the deployment keys are gone", async () => {
    await fixtureEndpoint(true);
    const res = await mint({});
    expect(res.status).toBe(503);
  });
});
