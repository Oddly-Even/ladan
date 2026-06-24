import { describe, expect, it } from "vitest";

import {
  asIntegrationUnreachable,
  fetchFailureReason,
  IntegrationUnreachableError,
} from "@/lib/net/integration-fetch";

/** undici wraps the real syscall error as `cause` under a `TypeError: fetch failed`. */
function fetchFailed(code: string): TypeError {
  const cause = Object.assign(new Error(`connect ${code}`), { code });
  return Object.assign(new TypeError("fetch failed"), { cause });
}

describe("fetchFailureReason", () => {
  it("maps connection-refused to 'refused'", () => {
    expect(fetchFailureReason(fetchFailed("ECONNREFUSED"))).toBe("refused");
  });

  it("maps DNS errors to 'dns'", () => {
    expect(fetchFailureReason(fetchFailed("ENOTFOUND"))).toBe("dns");
    expect(fetchFailureReason(fetchFailed("EAI_AGAIN"))).toBe("dns");
  });

  it("maps timeouts to 'timeout'", () => {
    expect(fetchFailureReason(fetchFailed("ETIMEDOUT"))).toBe("timeout");
    expect(fetchFailureReason(fetchFailed("UND_ERR_CONNECT_TIMEOUT"))).toBe("timeout");
    const named = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    expect(fetchFailureReason(named)).toBe("timeout");
  });

  it("maps resets to 'reset'", () => {
    expect(fetchFailureReason(fetchFailed("ECONNRESET"))).toBe("reset");
  });

  it("maps TLS/cert errors to 'tls'", () => {
    expect(fetchFailureReason(fetchFailed("ERR_TLS_CERT_ALTNAME_INVALID"))).toBe("tls");
    expect(fetchFailureReason(fetchFailed("UNABLE_TO_VERIFY_LEAF_SIGNATURE"))).toBe("tls");
  });

  it("falls back to 'network' for a bare fetch-failed TypeError", () => {
    expect(fetchFailureReason(new TypeError("fetch failed"))).toBe("network");
  });

  it("returns null for non-network errors", () => {
    expect(fetchFailureReason(new Error("boom"))).toBeNull();
    expect(fetchFailureReason(new TypeError("not iterable"))).toBeNull();
    expect(fetchFailureReason("nope")).toBeNull();
  });

  it("returns null for an explicit abort", () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(fetchFailureReason(abort)).toBeNull();
  });
});

describe("asIntegrationUnreachable", () => {
  it("wraps a network failure into a named, reasoned error", () => {
    const wrapped = asIntegrationUnreachable(
      "OpenWebUI",
      "http://host:3010",
      fetchFailed("ECONNREFUSED"),
    );
    expect(wrapped).toBeInstanceOf(IntegrationUnreachableError);
    expect(wrapped?.integration).toBe("OpenWebUI");
    expect(wrapped?.baseUrl).toBe("http://host:3010");
    expect(wrapped?.reason).toBe("refused");
    expect(wrapped?.message).toBe(
      "OpenWebUI at http://host:3010 is unreachable (connection refused)",
    );
  });

  it("returns null for a non-network error so the caller rethrows", () => {
    expect(asIntegrationUnreachable("Eneo", "http://x", new Error("400"))).toBeNull();
  });
});
