/**
 * The APP_ENCRYPTION_KEY placeholder guard: production runtime rejects the
 * two published placeholder keys (all-zero, sequential 0..31), but `next
 * build` — which runs with NODE_ENV=production and throwaway env in the
 * Docker build stage — must still parse (NEXT_PHASE=phase-production-build).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig, _resetConfigCache } from "@/lib/config";

const ZERO_KEY = Buffer.alloc(32, 0).toString("base64");
const SEQUENTIAL_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64");
const REAL_KEY = Buffer.alloc(32, 0xab).toString("base64");

function withKey(key: string, env: Record<string, string>) {
  vi.stubEnv("APP_ENCRYPTION_KEY", key);
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  _resetConfigCache();
  return loadConfig;
}

afterEach(() => {
  vi.unstubAllEnvs();
  _resetConfigCache();
});

describe("APP_ENCRYPTION_KEY placeholder guard", () => {
  it("rejects the all-zero key in production runtime", () => {
    const load = withKey(ZERO_KEY, { NODE_ENV: "production" });
    expect(load).toThrow(/published dev\/CI placeholder/);
  });

  it("rejects the sequential dev/CI key in production runtime", () => {
    const load = withKey(SEQUENTIAL_KEY, { NODE_ENV: "production" });
    expect(load).toThrow(/published dev\/CI placeholder/);
  });

  it("allows a placeholder during `next build` page-data collection", () => {
    const load = withKey(ZERO_KEY, {
      NODE_ENV: "production",
      NEXT_PHASE: "phase-production-build",
    });
    expect(load).not.toThrow();
  });

  it("allows a real key in production runtime", () => {
    const load = withKey(REAL_KEY, { NODE_ENV: "production" });
    expect(load).not.toThrow();
  });

  it("allows a placeholder outside production", () => {
    const load = withKey(ZERO_KEY, { NODE_ENV: "test" });
    expect(load).not.toThrow();
  });
});
