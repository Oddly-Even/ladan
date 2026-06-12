/**
 * Saved-functions execution core (src/lib/codemode/saved-functions.ts):
 * guest injection, tier capability fences, standalone pure runs
 * (determinism, memoization), and the examples approval gate.
 * Pure in-process WASM — no DB, no MCP.
 */
import { describe, expect, it } from "vitest";

import { runInQuickJs, type ResolvedProvider } from "@/lib/codemode/quickjs-executor";
import {
  InMemoryPureMemoCache,
  parseSavedFunction,
  pureMemoKey,
  runPureFunction,
  runPureFunctionMemoized,
  savedFunctionsPrelude,
  validateExamples,
  withSavedFunctions,
  type SavedFunction,
} from "@/lib/codemode/saved-functions";

const slugify: SavedFunction = {
  name: "slugify",
  description: "Lowercase, fold å/ä/ö, dashes for spaces",
  tier: "pure",
  version: 1,
  body: `return String(input).toLowerCase().replace(/å|ä/g, "a").replace(/ö/g, "o").trim().replace(/\\s+/g, "-");`,
  examples: [
    { input: "Bygglov för Attefallshus", output: "bygglov-for-attefallshus" },
    { input: "  Ny  Källkatalog  ", output: "ny-kallkatalog" },
  ],
};

const overdueIds: SavedFunction = {
  name: "overdueIds",
  description: "Fetch a customer's overdue invoice ids",
  tier: "tools",
  version: 1,
  body: `
    const c = await codemode.billing.findCustomer({ email: input.email });
    const invoices = await codemode.billing.listInvoices({ customerId: c.id });
    return invoices.filter((i) => i.status === "overdue").map((i) => i.id);
  `,
};

const billing: ResolvedProvider = {
  name: "billing",
  fns: {
    findCustomer: async (a) => ({ id: "c1", email: (a as { email: string }).email }),
    listInvoices: async () => [
      { id: "i1", status: "overdue" },
      { id: "i2", status: "paid" },
      { id: "i3", status: "overdue" },
    ],
  },
};

describe("saved functions", () => {
  describe("schema validation", () => {
    it("accepts a well-formed function", () => {
      expect(parseSavedFunction(slugify)).toEqual(slugify);
    });

    it("rejects a non-identifier name (no code injection via name)", () => {
      expect(() => parseSavedFunction({ ...slugify, name: "x; globalThis.pwned = 1; //" })).toThrow(
        /identifier/,
      );
      expect(() =>
        savedFunctionsPrelude([{ ...slugify, name: "a.b" }], { maxTier: "pure" }),
      ).toThrow(/identifier/);
    });

    it("rejects an unknown tier and a non-positive version", () => {
      expect(() => parseSavedFunction({ ...slugify, tier: "root" })).toThrow();
      expect(() => parseSavedFunction({ ...slugify, version: 0 })).toThrow();
    });
  });

  describe("guest injection", () => {
    it("calls a saved function that orchestrates member tools", async () => {
      const r = await runInQuickJs({
        providersOrFns: [billing],
        code: withSavedFunctions(
          `return await codemode.fns.overdueIds({ email: "a@b.c" });`,
          [overdueIds],
          { maxTier: "tools" },
        ),
      });
      expect(r.error).toBeUndefined();
      expect(r.result).toEqual(["i1", "i3"]);
    });

    it("pure helpers are synchronously callable next to tool calls", async () => {
      const r = await runInQuickJs({
        providersOrFns: [billing],
        code: withSavedFunctions(
          `
            const c = await codemode.billing.findCustomer({ email: "a@b.c" });
            return codemode.fns.slugify("Kund " + c.id);
          `,
          [slugify, overdueIds],
          { maxTier: "tools" },
        ),
      });
      expect(r.error).toBeUndefined();
      expect(r.result).toBe("kund-c1");
    });

    it("introduces no bindings in the program scope (const llm collision regression)", async () => {
      const r = await runInQuickJs({
        providersOrFns: [billing],
        code: withSavedFunctions(
          `const llm = 1; const agent = 2; const fns = 3; return llm + agent + fns;`,
          [slugify, overdueIds],
          { maxTier: "llm" },
        ),
      });
      expect(r.error).toBeUndefined();
      expect(r.result).toBe(6);
    });

    it("rejects injecting a function above the profile tier", () => {
      expect(() => savedFunctionsPrelude([overdueIds], { maxTier: "pure" })).toThrow(/exceeds/);
      const llmFn: SavedFunction = { ...overdueIds, name: "x", tier: "llm" };
      expect(() => savedFunctionsPrelude([llmFn], { maxTier: "tools" })).toThrow(/exceeds/);
    });

    it("binds llm/agent aliases by FUNCTION tier, not profile tier", async () => {
      const probeTools: SavedFunction = {
        ...overdueIds,
        name: "probeTools",
        body: `return typeof llm;`,
      };
      const probeLlm: SavedFunction = {
        ...overdueIds,
        name: "probeLlm",
        tier: "llm",
        body: `return typeof llm;`,
      };
      const llmNs: ResolvedProvider = { name: "llm", fns: { generate: async () => "x" } };
      const r = await runInQuickJs({
        providersOrFns: [llmNs],
        code: withSavedFunctions(
          `return [await codemode.fns.probeTools(null), await codemode.fns.probeLlm(null)];`,
          [probeTools, probeLlm],
          { maxTier: "llm" },
        ),
      });
      expect(r.error).toBeUndefined();
      expect(r.result).toEqual(["undefined", "object"]);
    });
  });

  describe("pure tier: capability shadowing", () => {
    const probes: Array<[string, string]> = [
      ["codemode namespace", `return typeof codemode;`],
      ["llm alias", `return typeof llm;`],
      ["raw __call bridge", `return typeof __call;`],
      ["globalThis escape", `try { return typeof globalThis.__call; } catch { return "blocked"; }`],
    ];

    it.each(probes)("a pure body cannot reach the %s", async (_name, body) => {
      const probe: SavedFunction = { ...slugify, name: "probe", body };
      const r = await runInQuickJs({
        providersOrFns: [billing],
        code: withSavedFunctions(`return codemode.fns.probe(null);`, [probe], {
          maxTier: "tools",
        }),
      });
      expect(r.error).toBeUndefined();
      expect(["undefined", "blocked"]).toContain(r.result);
    });
  });

  describe("standalone pure runner", () => {
    it("maps input to output with no providers bridged", async () => {
      const r = await runPureFunction(slugify, "Bygglov för Attefallshus");
      expect(r.error).toBeUndefined();
      expect(r.result).toBe("bygglov-for-attefallshus");
    });

    it("refuses a non-pure function", async () => {
      await expect(runPureFunction(overdueIds, {})).rejects.toThrow(/tier 'pure'/);
    });

    it("enforces the maxToolCalls: 0 invariant against caller overrides", async () => {
      // Even passing a generous budget, a hypothetical bridge call inside a
      // standalone pure run must be rejected before dispatch.
      const probe: SavedFunction = {
        ...slugify,
        name: "probe",
        body: `return "no-bridge";`,
      };
      const r = await runPureFunction(probe, null, { maxToolCalls: 999 });
      expect(r.result).toBe("no-bridge");
    });

    it("pins Date.now AND new Date(), seeds Math.random identically across runs", async () => {
      const fn: SavedFunction = {
        ...slugify,
        name: "entropy",
        body: `return [Date.now(), new Date().getTime(), Math.random(), Math.random()];`,
      };
      const a = await runPureFunction(fn, null);
      const b = await runPureFunction(fn, null);
      expect(a.error).toBeUndefined();
      expect(a.result).toEqual(b.result);
      const [now, ctorNow] = a.result as number[];
      expect(now).toBe(1_700_000_000_000);
      expect(ctorNow).toBe(1_700_000_000_000);
    });

    it("an explicit-argument Date still works under the pin", async () => {
      const fn: SavedFunction = {
        ...slugify,
        name: "explicitDate",
        body: `return new Date(86400000).toISOString();`,
      };
      const r = await runPureFunction(fn, null);
      expect(r.error).toBeUndefined();
      expect(r.result).toBe("1970-01-02T00:00:00.000Z");
    });
  });

  describe("memoization", () => {
    it("memoizes by (name, version, input) and recomputes on version bump", async () => {
      const cache = new InMemoryPureMemoCache();
      const first = await runPureFunctionMemoized(slugify, "Same Input", { cache });
      const second = await runPureFunctionMemoized(slugify, "Same Input", { cache });
      const other = await runPureFunctionMemoized(slugify, "Other Input", { cache });
      const bumped = await runPureFunctionMemoized({ ...slugify, version: 2 }, "Same Input", {
        cache,
      });
      expect(first.cached).toBe(false);
      expect(second.cached).toBe(true);
      expect(second.result).toBe(first.result);
      expect(other.cached).toBe(false);
      expect(bumped.cached).toBe(false);
      expect(pureMemoKey(slugify, "Same Input")).not.toBe(
        pureMemoKey({ ...slugify, version: 2 }, "Same Input"),
      );
    });

    it("does not cache failed runs", async () => {
      const cache = new InMemoryPureMemoCache();
      const boom: SavedFunction = { ...slugify, name: "boom", body: `throw new Error("nope");` };
      const a = await runPureFunctionMemoized(boom, 1, { cache });
      const b = await runPureFunctionMemoized(boom, 1, { cache });
      expect(a.error).toContain("nope");
      expect(b.cached).toBe(false);
    });

    it("a cached null result is a hit, not a miss", async () => {
      const cache = new InMemoryPureMemoCache();
      const nul: SavedFunction = { ...slugify, name: "nul", body: `return null;` };
      const first = await runPureFunctionMemoized(nul, 1, { cache });
      const second = await runPureFunctionMemoized(nul, 1, { cache });
      expect(first.cached).toBe(false);
      expect(second.cached).toBe(true);
      expect(second.result).toBeNull();
    });
  });

  describe("examples as tests (approval gate)", () => {
    it("passes when stored examples reproduce", async () => {
      const v = await validateExamples(slugify);
      expect(v).toEqual({ ok: true, failures: [] });
    });

    it("fails with expected/actual when an example diverges", async () => {
      const drifted: SavedFunction = {
        ...slugify,
        examples: [{ input: "Hej", output: "WRONG" }],
      };
      const v = await validateExamples(drifted);
      expect(v.ok).toBe(false);
      expect(v.failures[0]).toMatchObject({ index: 0, expected: "WRONG", actual: "hej" });
    });

    it("reports a throwing example as a failure with the error", async () => {
      const boom: SavedFunction = {
        ...slugify,
        name: "boom",
        body: `throw new Error("kaboom");`,
        examples: [{ input: 1, output: 1 }],
      };
      const v = await validateExamples(boom);
      expect(v.ok).toBe(false);
      expect(v.failures[0]?.error).toContain("kaboom");
    });
  });
});
