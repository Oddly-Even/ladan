/**
 * Turnstile is deployment-wide env config: `turnstileConfig()` requires both
 * TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY (config refuses one without the
 * other), and `verifyTurnstile` trusts only `success: true` from siteverify.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfig, _resetConfigCache } from "@/lib/config";
import { turnstileConfig, verifyTurnstile } from "@/lib/completion-endpoints/turnstile";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  _resetConfigCache();
});

function stubEnv(env: Record<string, string>) {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  _resetConfigCache();
}

describe("turnstileConfig", () => {
  it("is null when the env pair is unset", () => {
    expect(turnstileConfig()).toBeNull();
  });

  it("returns both keys when set", () => {
    stubEnv({ TURNSTILE_SITE_KEY: "0xsite", TURNSTILE_SECRET_KEY: "0xsecret" });
    expect(turnstileConfig()).toEqual({ sitekey: "0xsite", secret: "0xsecret" });
  });

  it("config refuses a sitekey without a secret (and vice versa)", () => {
    stubEnv({ TURNSTILE_SITE_KEY: "0xsite" });
    expect(loadConfig).toThrow(/must be set together/);
    vi.unstubAllEnvs();
    stubEnv({ TURNSTILE_SECRET_KEY: "0xsecret" });
    expect(loadConfig).toThrow(/must be set together/);
  });
});

describe("verifyTurnstile", () => {
  function stubSiteverify(body: unknown) {
    const calls: Array<{ url: string; form: URLSearchParams }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, form: new URLSearchParams(String(init.body)) });
      return new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
      });
    });
    return calls;
  }

  it("rejects a missing token without calling siteverify", async () => {
    const calls = stubSiteverify({ success: true });
    expect(await verifyTurnstile("sec", undefined, "1.2.3.4")).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("accepts success: true and forwards secret, token and ip", async () => {
    const calls = stubSiteverify({ success: true });
    expect(await verifyTurnstile("sec", "tok", "1.2.3.4")).toBe(true);
    expect(calls[0]!.url).toContain("challenges.cloudflare.com");
    expect(calls[0]!.form.get("secret")).toBe("sec");
    expect(calls[0]!.form.get("response")).toBe("tok");
    expect(calls[0]!.form.get("remoteip")).toBe("1.2.3.4");
  });

  it("rejects success: false and non-JSON bodies", async () => {
    stubSiteverify({ success: false });
    expect(await verifyTurnstile("sec", "tok", undefined)).toBe(false);
    vi.stubGlobal("fetch", async () => new Response("not json"));
    expect(await verifyTurnstile("sec", "tok", undefined)).toBe(false);
  });

  it("fails closed when siteverify is unreachable", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("network down");
    });
    expect(await verifyTurnstile("sec", "tok", undefined)).toBe(false);
  });
});
