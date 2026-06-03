/**
 * Unit coverage for the code-mode QuickJS sandbox. Pure in-process WASM — no DB,
 * no MCP. Tools are plain async fakes. Asserts orchestration, capability
 * isolation (escape attempts), and resource limits, and that the host survives
 * every case with a clean `error`.
 */
import { describe, expect, it } from "vitest";
import { runInQuickJs, type ResolvedProvider } from "@/lib/codemode/quickjs-executor";

const providers: ResolvedProvider[] = [
  {
    name: "billing",
    fns: {
      findCustomer: async (a) => ({ id: "c1", email: (a as { email: string }).email }),
      listInvoices: async (a) => [
        {
          id: "i1",
          customerId: (a as { customerId: string }).customerId,
          status: "overdue",
          amount: 100,
        },
        {
          id: "i2",
          customerId: (a as { customerId: string }).customerId,
          status: "paid",
          amount: 50,
        },
        {
          id: "i3",
          customerId: (a as { customerId: string }).customerId,
          status: "overdue",
          amount: 75,
        },
      ],
      boom: async () => {
        throw new Error("tool exploded");
      },
      unserializable: async () => {
        const o: Record<string, unknown> = {};
        o.self = o;
        return o;
      },
      slow: async () => new Promise((r) => setTimeout(() => r("done"), 10_000)),
    },
  },
];

describe("codemode QuickJS executor", () => {
  it("orchestrates tools (loop/join/filter/map) and captures logs", async () => {
    const r = await runInQuickJs({
      providersOrFns: providers,
      code: `
        const customer = await codemode.billing.findCustomer({ email: "alice@example.com" });
        const invoices = await codemode.billing.listInvoices({ customerId: customer.id });
        console.log("got", invoices.length, "invoices");
        return invoices.filter(i => i.status === "overdue").map(i => ({ id: i.id, amount: i.amount }));
      `,
    });
    expect(r.error).toBeUndefined();
    expect(r.result).toEqual([
      { id: "i1", amount: 100 },
      { id: "i3", amount: 75 },
    ]);
    expect(r.logs?.some((l) => l.includes("got 3 invoices"))).toBe(true);
  });

  it("supports the flat-record namespace form", async () => {
    const r = await runInQuickJs({
      providersOrFns: { ping: async () => "pong" },
      code: `return await codemode.ping();`,
    });
    expect(r.result).toBe("pong");
  });

  describe("capability isolation", () => {
    const cases: Array<[string, string]> = [
      ["process", "return typeof process"],
      ["Bun", "return typeof Bun"],
      ["fetch", "return typeof fetch"],
      ["require", "return typeof require"],
      ["globalThis.process", "return typeof globalThis.process"],
      ["WebAssembly", "return typeof WebAssembly"],
      ["dynamic import", `try { await import("fs"); return "LEAK"; } catch { return "blocked"; }`],
      [
        "Function escape",
        `try { return typeof Function("return this")().process; } catch { return "blocked"; }`,
      ],
    ];
    it.each(cases)("denies %s", async (_name, code) => {
      const r = await runInQuickJs({ providersOrFns: providers, code });
      expect(["undefined", "blocked"]).toContain(r.result);
    });
  });

  describe("resource limits", () => {
    it("times out an infinite loop, host survives", async () => {
      const r = await runInQuickJs({
        providersOrFns: providers,
        timeoutMs: 300,
        code: `while (true) {}`,
      });
      expect(r.error).toBeDefined();
    });

    it("times out a tool that never resolves", async () => {
      const r = await runInQuickJs({
        providersOrFns: providers,
        timeoutMs: 800,
        code: `await codemode.billing.slow(); return "never";`,
      });
      expect(r.error).toBeDefined();
    });

    it("times out a guest parked on a never-settling promise", async () => {
      // No pending QuickJS job and no host tool timer — only the host-level
      // wall-clock guard can unstick this.
      const r = await runInQuickJs({
        providersOrFns: providers,
        timeoutMs: 300,
        code: `await new Promise(() => {}); return "never";`,
      });
      expect(r.error).toBeDefined();
    });

    it("counts the output cap in UTF-8 bytes, not string length", async () => {
      // 100 × "€" = 100 UTF-16 units but 300 UTF-8 bytes; a byte cap of 150
      // rejects it, a string-length cap would wrongly pass.
      const r = await runInQuickJs({
        providersOrFns: providers,
        maxOutputBytes: 150,
        code: `return "€".repeat(100);`,
      });
      expect(r.error).toContain("too large");
    });

    it("enforces maxToolCalls", async () => {
      const r = await runInQuickJs({
        providersOrFns: providers,
        maxToolCalls: 3,
        code: `for (let i = 0; i < 10; i++) { await codemode.billing.findCustomer({ email: "x" }); } return "done";`,
      });
      expect(r.error).toContain("tool-call limit");
    });

    it("rejects oversized return values", async () => {
      const r = await runInQuickJs({
        providersOrFns: providers,
        maxOutputBytes: 200,
        code: `return new Array(10000).fill("xxxxxxxx");`,
      });
      expect(r.error).toContain("too large");
    });

    it("surfaces a thrown tool error cleanly", async () => {
      const r = await runInQuickJs({
        providersOrFns: providers,
        code: `await codemode.billing.boom(); return "never";`,
      });
      expect(r.error).toContain("tool exploded");
    });

    it("delivers a tool error to guest catch as a real Error", async () => {
      const r = await runInQuickJs({
        providersOrFns: providers,
        code: `try { await codemode.billing.boom(); }
               catch (e) { return { message: e.message, isError: e instanceof Error }; }`,
      });
      expect(r.error).toBeUndefined();
      expect(r.result).toEqual({ message: "tool exploded", isError: true });
    });

    it("rejects an unserializable tool return", async () => {
      const r = await runInQuickJs({
        providersOrFns: providers,
        code: `return await codemode.billing.unserializable();`,
      });
      expect(r.error).toBeDefined();
    });

    it("surfaces a guest exception cleanly", async () => {
      const r = await runInQuickJs({
        providersOrFns: providers,
        code: `return JSON.parse("{not json");`,
      });
      expect(r.error).toBeDefined();
    });

    it("bounds deep recursion, host survives", async () => {
      const r = await runInQuickJs({
        providersOrFns: providers,
        timeoutMs: 1000,
        code: `function f(n){ return n<=0?0:f(n-1)+1 } return f(1000000);`,
      });
      expect(r.error).toBeDefined();
    });

    it("recovers after a runtime-aborting run (module self-heals)", async () => {
      // Deep recursion can abort the WASM runtime at teardown and poison the
      // shared module; the next run must still work.
      await runInQuickJs({
        providersOrFns: providers,
        code: `function f(n){ return n<=0?0:f(n-1)+1 } return f(1000000);`,
      });
      const r = await runInQuickJs({
        providersOrFns: providers,
        code: `const c = await codemode.billing.findCustomer({ email: "a@b.c" }); return c.id;`,
      });
      expect(r.error).toBeUndefined();
      expect(r.result).toBe("c1");
    });
  });
});
