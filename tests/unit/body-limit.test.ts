import { describe, expect, it } from "vitest";

import { readFormDataBounded, readJsonBounded } from "@/lib/api/body-limit";

function jsonRequest(body: string, headers: Record<string, string> = {}): Request {
  return new Request("http://x/", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

describe("readJsonBounded", () => {
  it("parses a small body", async () => {
    const res = await readJsonBounded(jsonRequest(JSON.stringify({ a: 1 })), 1024);
    expect(res).toEqual({ ok: true, value: { a: 1 } });
  });

  it("rejects on the declared Content-Length before reading the body", async () => {
    const res = await readJsonBounded(jsonRequest("{}", { "content-length": "999999" }), 1024);
    expect(res).toMatchObject({ ok: false, status: 413 });
  });

  it("rejects an over-limit streamed body", async () => {
    const res = await readJsonBounded(jsonRequest(`"${"x".repeat(4096)}"`), 1024);
    expect(res).toMatchObject({ ok: false, status: 413 });
  });

  it("returns 400 on malformed JSON within the limit", async () => {
    const res = await readJsonBounded(jsonRequest("{nope"), 1024);
    expect(res).toMatchObject({ ok: false, status: 400 });
  });
});

describe("readFormDataBounded", () => {
  it("parses bounded multipart", async () => {
    const form = new FormData();
    form.set("file", new File(["hello"], "a.txt", { type: "text/plain" }));
    const req = new Request("http://x/", { method: "POST", body: form });
    const res = await readFormDataBounded(req, 64 * 1024);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.get("file")).toBeInstanceOf(File);
  });

  it("rejects an over-limit multipart body", async () => {
    const form = new FormData();
    form.set("file", new File(["x".repeat(8192)], "a.txt", { type: "text/plain" }));
    const req = new Request("http://x/", { method: "POST", body: form });
    const res = await readFormDataBounded(req, 1024);
    expect(res).toMatchObject({ ok: false, status: 413 });
  });

  it("returns 400 for a non-multipart body", async () => {
    const res = await readFormDataBounded(jsonRequest("{}"), 1024);
    expect(res).toMatchObject({ ok: false, status: 400 });
  });
});
