import { describe, expect, it } from "vitest";
import { randomUUID } from "@/lib/uuid";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("randomUUID", () => {
  it("returns a v4 UUID via crypto.randomUUID when available", () => {
    expect(randomUUID()).toMatch(V4);
  });

  it("falls back to getRandomValues in an insecure context (no crypto.randomUUID)", () => {
    const orig = crypto.randomUUID;
    // Simulate a non-secure-context runtime where the method is absent.
    // @ts-expect-error — intentionally clearing the optional method.
    crypto.randomUUID = undefined;
    try {
      expect(randomUUID()).toMatch(V4);
    } finally {
      crypto.randomUUID = orig;
    }
  });
});
