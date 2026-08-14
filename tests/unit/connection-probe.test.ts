import { describe, expect, it } from "vitest";

import { ConnectionProbeError, probeConnection } from "@/lib/integrations/connection-probe";
import { IntegrationAuthError, IntegrationUnreachableError } from "@/lib/net/integration-fetch";

describe("probeConnection", () => {
  it("reports the destination count the credential can see", async () => {
    await expect(probeConnection(async () => ({ destinations: 3 }))).resolves.toEqual({
      ok: true,
      destinations: 3,
    });
  });

  it("omits the count for probes that read a config surface instead", async () => {
    await expect(probeConnection(async () => ({}))).resolves.toEqual({ ok: true });
  });

  it("distinguishes a refused credential from an unreachable host", async () => {
    const refused = await probeConnection(() => {
      throw new IntegrationAuthError("Eneo", "http://eneo:8123", 401);
    });
    const unreachable = await probeConnection(() => {
      throw new IntegrationUnreachableError("Eneo", "http://eneo:8123", "refused");
    });
    expect(refused.ok).toBe(false);
    expect(unreachable.ok).toBe(false);
    expect(refused.ok === false && refused.reason).toBe("unauthorized");
    expect(unreachable.ok === false && unreachable.reason).toBe("unreachable");
  });

  it("classifies anything else as 'error' rather than throwing", async () => {
    const res = await probeConnection(() => {
      throw new Error("non-JSON response");
    });
    expect(res).toEqual({ ok: false, reason: "error", detail: "non-JSON response" });
  });

  it("never throws, even on a non-Error rejection", async () => {
    await expect(probeConnection(() => Promise.reject("nope"))).resolves.toEqual({
      ok: false,
      reason: "error",
      detail: "nope",
    });
  });
});

describe("ConnectionProbeError", () => {
  it("keeps the classified reason for the web adapter to translate", () => {
    const err = new ConnectionProbeError("Eneo", "http://eneo:8123", "unauthorized", "401");
    expect(err.reason).toBe("unauthorized");
    expect(err.integration).toBe("Eneo");
    expect(err.baseUrl).toBe("http://eneo:8123");
    // The message stays stable English — the management MCP shows it verbatim.
    expect(err.message).toContain("did not accept the credential (unauthorized)");
  });
});
