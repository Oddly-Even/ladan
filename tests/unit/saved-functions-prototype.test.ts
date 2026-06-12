/**
 * Verification harness for the saved-functions RFC prototype
 * (docs/rfcs/saved-functions-and-routines.md, src/lib/codemode/saved-functions.ts).
 *
 * Each describe block answers one question the RFC depends on:
 *   1. do guest-injected saved functions compose member tools?
 *   2. does pure-tier shadowing actually contain a hostile body?
 *   3. does the standalone pure runner give deterministic, memoizable output?
 *   4. does the examples-as-tests approval gate work?
 *   5. does an llm-tier function reach a bridged `llm.generate` host call?
 *   6. how do the wall-clock limits interact with slow host (LLM) calls?
 */
import { describe, expect, it } from "vitest";

import { runInQuickJs, type ResolvedProvider } from "@/lib/codemode/quickjs-executor";
import {
  clearPureMemo,
  runPureFunction,
  runPureFunctionMemoized,
  savedFunctionsPrelude,
  validateExamples,
  withSavedFunctions,
  type SavedFunction,
} from "@/lib/codemode/saved-functions";

const slugify: SavedFunction = {
  name: "slugify",
  description: "Lowercase, strip diacritics-ish, dashes for spaces",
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

describe("saved functions prototype", () => {
  describe("tools tier: guest-injected composition", () => {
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

    it("rejects injecting a function above the profile tier", () => {
      expect(() => savedFunctionsPrelude([overdueIds], { maxTier: "pure" })).toThrow(/exceeds/);
    });

    it("rejects a non-identifier name (no code injection via name)", () => {
      const evil = { ...slugify, name: "x; globalThis.pwned = 1; //" };
      expect(() => savedFunctionsPrelude([evil], { maxTier: "pure" })).toThrow(/identifier/);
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

    it("a pure body calling a tool through a smuggled reference still fails the budget", async () => {
      // Even if shadowing were bypassed, the standalone profile has
      // maxToolCalls: 0, so the bridge rejects the very first call.
      const r = await runInQuickJs({
        providersOrFns: [billing],
        maxToolCalls: 0,
        code: `return await codemode.billing.findCustomer({ email: "a@b.c" });`,
      });
      expect(r.error).toContain("tool-call limit");
    });
  });

  describe("pure tier: standalone runner determinism", () => {
    it("maps input to output with no providers bridged", async () => {
      const r = await runPureFunction(slugify, "Bygglov för Attefallshus");
      expect(r.error).toBeUndefined();
      expect(r.result).toBe("bygglov-for-attefallshus");
    });

    it("pins the clock and seeds Math.random identically across runs", async () => {
      const fn: SavedFunction = {
        ...slugify,
        name: "entropy",
        body: `return [Date.now(), Math.random(), Math.random()];`,
      };
      const a = await runPureFunction(fn, null);
      const b = await runPureFunction(fn, null);
      expect(a.error).toBeUndefined();
      expect(a.result).toEqual(b.result);
      expect((a.result as number[])[0]).toBe(1700000000000);
    });

    it("memoizes by (name, version, input) and recomputes on version bump", async () => {
      clearPureMemo();
      const first = await runPureFunctionMemoized(slugify, "Same Input");
      const second = await runPureFunctionMemoized(slugify, "Same Input");
      const other = await runPureFunctionMemoized(slugify, "Other Input");
      const bumped = await runPureFunctionMemoized({ ...slugify, version: 2 }, "Same Input");
      expect(first.cached).toBe(false);
      expect(second.cached).toBe(true);
      expect(second.result).toBe(first.result);
      expect(other.cached).toBe(false);
      expect(bumped.cached).toBe(false);
    });

    it("does not cache failed runs", async () => {
      clearPureMemo();
      const boom: SavedFunction = { ...slugify, name: "boom", body: `throw new Error("nope");` };
      const a = await runPureFunctionMemoized(boom, 1);
      const b = await runPureFunctionMemoized(boom, 1);
      expect(a.error).toContain("nope");
      expect(b.cached).toBe(false);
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
  });

  describe("llm tier: bridged agency", () => {
    const llmProvider: ResolvedProvider = {
      name: "llm",
      fns: {
        generate: async (a) => {
          await new Promise((r) => setTimeout(r, 50));
          return { text: `CLASSIFIED:${(a as { prompt: string }).prompt.length}` };
        },
      },
    };

    it("an llm-tier saved function awaits llm.generate next to tools and pure helpers", async () => {
      const triage: SavedFunction = {
        name: "triage",
        description: "Classify overdue invoices with an LLM verdict",
        tier: "llm",
        version: 1,
        body: `
          const ids = await codemode.fns.overdueIds({ email: input.email });
          const verdict = await llm.generate({ prompt: "classify " + ids.join(",") });
          return { slug: codemode.fns.slugify("Resultat Klart"), ids, verdict: verdict.text };
        `,
      };
      const r = await runInQuickJs({
        providersOrFns: [billing, llmProvider],
        timeoutMs: 5000,
        code: withSavedFunctions(
          `return await codemode.fns.triage({ email: "a@b.c" });`,
          [slugify, overdueIds, triage],
          { maxTier: "llm" },
        ),
      });
      expect(r.error).toBeUndefined();
      expect(r.result).toMatchObject({ slug: "resultat-klart", ids: ["i1", "i3"] });
      expect((r.result as { verdict: string }).verdict).toMatch(/^CLASSIFIED:/);
    });
  });

  describe("limits learning: host-call latency burns the guest wall clock", () => {
    const slowLlm: ResolvedProvider = {
      name: "llm",
      fns: {
        generate: async () => {
          await new Promise((r) => setTimeout(r, 700));
          return { text: "ok" };
        },
      },
    };

    it("a slow host call under the interactive profile dies at the overall deadline, not the per-tool budget", async () => {
      const r = await runInQuickJs({
        providersOrFns: [slowLlm],
        timeoutMs: 300,
        maxToolMs: 5000, // per-tool budget is ample — the WALL clock kills it
        code: `await codemode.llm.generate({ prompt: "x" }); return "never";`,
      });
      expect(r.error).toBeDefined();
    });

    it("the same call succeeds under a routine-scale wall clock", async () => {
      const r = await runInQuickJs({
        providersOrFns: [slowLlm],
        timeoutMs: 5000,
        maxToolMs: 2000,
        code: `const v = await codemode.llm.generate({ prompt: "x" }); return v.text;`,
      });
      expect(r.error).toBeUndefined();
      expect(r.result).toBe("ok");
    });
  });
});
