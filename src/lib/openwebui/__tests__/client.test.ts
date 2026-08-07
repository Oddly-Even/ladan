import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpenWebUiClient, OpenWebUiApiError } from "@/lib/openwebui/client";
import { IntegrationAuthError } from "@/lib/net/integration-fetch";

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
  it("lists models from /export with a bearer header and trims the base URL", async () => {
    const calls = mockFetch(() => ({ body: [{ id: "m1" }, { id: "m2" }] }));
    const client = createOpenWebUiClient(conn);
    const models = await client.listModels();

    expect(models.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/models/export");
    const headers = calls[0]!.init!.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret-token");
  });

  it("unwraps a { items: [...] } list shape", async () => {
    mockFetch(() => ({ body: { items: [{ id: "x" }], total: 1 } }));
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

    // Update POSTs to the un-suffixed route; the id rides in the body.
    expect(calls[1]!.url).toBe("https://chat.example.org/api/v1/models/model/update");
    const sent = JSON.parse(calls[1]!.init!.body as string);
    // system overridden, temperature preserved, top-level name preserved, id present.
    expect(sent).toEqual({ id: "m1", name: "Old", params: { temperature: 0.2, system: "new" } });
  });

  it("deleteModel posts the id in the body, not a query param", async () => {
    const calls = mockFetch(() => ({ body: true }));
    const client = createOpenWebUiClient(conn);
    await client.deleteModel("ladan-knowledge-assistant");
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/models/model/delete");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(calls[0]!.init!.body as string)).toEqual({ id: "ladan-knowledge-assistant" });
  });

  it("encodes the model id in query params", async () => {
    const calls = mockFetch(() => ({ body: { id: "a/b" } }));
    const client = createOpenWebUiClient(conn);
    await client.getModel("a/b c");
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/models/model?id=a%2Fb%20c");
  });

  it("throws OpenWebUiApiError on a non-2xx response", async () => {
    mockFetch(() => ({ status: 500, body: "boom" }));
    const client = createOpenWebUiClient(conn);
    await expect(client.listModels()).rejects.toBeInstanceOf(OpenWebUiApiError);
  });

  // 401/403 get their own vendor-neutral type: a refused token has a different
  // fix than a generic API fault, and every surface classifies on that type.
  it.each([401, 403])("throws IntegrationAuthError on %i", async (status) => {
    mockFetch(() => ({ status, body: "forbidden" }));
    const client = createOpenWebUiClient(conn);
    await expect(client.listModels()).rejects.toBeInstanceOf(IntegrationAuthError);
  });

  it("createPrompt posts a public PromptForm with both name and title set", async () => {
    const calls = mockFetch(() => ({ body: { id: "uuid-1", command: "/overview" } }));
    const client = createOpenWebUiClient(conn);
    await client.createPrompt({ command: "/overview", title: "Overview", content: "Body" });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/prompts/create");
    const sent = JSON.parse(calls[0]!.init!.body as string);
    expect(sent).toEqual({
      command: "/overview",
      name: "Overview",
      title: "Overview",
      content: "Body",
      access_control: null,
    });
  });

  it("listPrompts unwraps a { data: [...] } shape", async () => {
    mockFetch(() => ({ body: { data: [{ id: "p1", command: "/a", content: "x" }] } }));
    const client = createOpenWebUiClient(conn);
    expect((await client.listPrompts()).map((p) => p.command)).toEqual(["/a"]);
  });

  it("updatePrompt posts to the id-keyed update route", async () => {
    const calls = mockFetch(() => ({ body: { id: "uuid-1" } }));
    const client = createOpenWebUiClient(conn);
    await client.updatePrompt("uuid-1", { command: "/overview", title: "T", content: "C" });
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/prompts/id/uuid-1/update");
    expect(calls[0]!.init?.method).toBe("POST");
  });

  it("deletePrompt issues a DELETE and swallows a 404", async () => {
    const calls = mockFetch(() => ({ status: 404, body: "not found" }));
    const client = createOpenWebUiClient(conn);
    await expect(client.deletePrompt("gone")).resolves.toBeUndefined();
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/prompts/id/gone/delete");
    expect(calls[0]!.init?.method).toBe("DELETE");
  });

  it("getBanners reads the dedicated banners config route", async () => {
    const calls = mockFetch(() => ({ body: [{ id: "b1", content: "hi" }] }));
    const client = createOpenWebUiClient(conn);
    expect((await client.getBanners()).map((b) => b.id)).toEqual(["b1"]);
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/configs/banners");
  });

  it("setBanners posts the list under a { banners } body", async () => {
    const calls = mockFetch(() => ({ body: [{ id: "b1", content: "hi" }] }));
    const client = createOpenWebUiClient(conn);
    await client.setBanners([{ id: "b1", content: "hi" }]);
    expect(calls[0]!.url).toBe("https://chat.example.org/api/v1/configs/banners");
    expect(JSON.parse(calls[0]!.init!.body as string)).toEqual({
      banners: [{ id: "b1", content: "hi" }],
    });
  });
});
