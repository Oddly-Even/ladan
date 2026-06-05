import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpenWebUiClient, OpenWebUiApiError } from "@/lib/openwebui/client";

type Call = { url: string; init: RequestInit | undefined };

function mockFetch(
  handler: (url: string, init?: RequestInit) => { status?: number; body: unknown },
) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const { status = 200, body } = handler(url, init);
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
    } as Response;
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

const conn = { baseUrl: "https://chat.example.org/", token: "secret-token" };

afterEach(() => vi.unstubAllGlobals());

describe("OpenWebUI client", () => {
  it("lists models with a bearer header and trims the base URL", async () => {
    const calls = mockFetch(() => ({ body: [{ id: "m1" }, { id: "m2" }] }));
    const client = createOpenWebUiClient(conn);
    const models = await client.listModels();

    expect(models.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/models/");
    const headers = calls[0]!.init!.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret-token");
  });

  it("unwraps a { data: [...] } list shape", async () => {
    mockFetch(() => ({ body: { data: [{ id: "x" }] } }));
    const client = createOpenWebUiClient(conn);
    expect((await client.listModels()).map((m) => m.id)).toEqual(["x"]);
  });

  it("updateModel does GET → deep-merge → POST, preserving untouched fields", async () => {
    const calls = mockFetch((url, init) => {
      if (init?.method === "POST") return { body: { id: "m1", ok: true } };
      return { body: { id: "m1", name: "Old", params: { temperature: 0.2, system: "old" } } };
    });
    const client = createOpenWebUiClient(conn);
    await client.updateModel("m1", { params: { system: "new" } });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/models/model?id=m1");
    expect(calls[0]!.init?.method ?? "GET").toBe("GET");

    expect(calls[1]!.url).toBe("https://chat.example.org/api/v1/models/model/update?id=m1");
    const sent = JSON.parse(calls[1]!.init!.body as string);
    // system overridden, temperature preserved, top-level name preserved.
    expect(sent).toEqual({ id: "m1", name: "Old", params: { temperature: 0.2, system: "new" } });
  });

  it("encodes the model id in query params", async () => {
    const calls = mockFetch(() => ({ body: { id: "a/b" } }));
    const client = createOpenWebUiClient(conn);
    await client.getModel("a/b c");
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/models/model?id=a%2Fb%20c");
  });

  it("throws OpenWebUiApiError on a non-2xx response", async () => {
    mockFetch(() => ({ status: 403, body: "forbidden" }));
    const client = createOpenWebUiClient(conn);
    await expect(client.listModels()).rejects.toBeInstanceOf(OpenWebUiApiError);
  });
});
