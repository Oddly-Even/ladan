/**
 * Provider-fault classification (`isProviderFault`): the gate for the
 * standby rescue. Availability problems qualify; auth/validation errors
 * and user aborts never do — failing over on a 401 would mask a rotated
 * key.
 */
import { describe, expect, it } from "vitest";
import { APICallError } from "@ai-sdk/provider";

import { isProviderFault } from "@/lib/providers/provider-faults";

function apiError(statusCode: number | undefined): APICallError {
  return new APICallError({
    message: "boom",
    url: "https://llm.example/v1/embeddings",
    requestBodyValues: {},
    statusCode,
  });
}

describe("isProviderFault", () => {
  it("classifies availability statuses as faults", () => {
    expect(isProviderFault(apiError(429))).toBe(true);
    expect(isProviderFault(apiError(500))).toBe(true);
    expect(isProviderFault(apiError(502))).toBe(true);
    expect(isProviderFault(apiError(503))).toBe(true);
    expect(isProviderFault(apiError(408))).toBe(true);
    // No HTTP answer at all — network-level failure wrapped by the SDK.
    expect(isProviderFault(apiError(undefined))).toBe(true);
  });

  it("never treats auth/validation 4xx as faults", () => {
    expect(isProviderFault(apiError(400))).toBe(false);
    expect(isProviderFault(apiError(401))).toBe(false);
    expect(isProviderFault(apiError(403))).toBe(false);
    expect(isProviderFault(apiError(404))).toBe(false);
    expect(isProviderFault(apiError(422))).toBe(false);
  });

  it("classifies timeouts and connection errors, but not aborts", () => {
    const timeout = new Error("embedMany timed out after 30000ms");
    timeout.name = "TimeoutError";
    expect(isProviderFault(timeout)).toBe(true);

    const fetchFail = new TypeError("fetch failed");
    expect(isProviderFault(fetchFail)).toBe(true);

    const refused = new Error("connect ECONNREFUSED") as NodeJS.ErrnoException;
    refused.code = "ECONNREFUSED";
    expect(isProviderFault(refused)).toBe(true);

    const abort = new Error("operation aborted");
    abort.name = "AbortError";
    expect(isProviderFault(abort)).toBe(false);

    expect(isProviderFault(new Error("some application bug"))).toBe(false);
    expect(isProviderFault("not even an error")).toBe(false);
  });
});
