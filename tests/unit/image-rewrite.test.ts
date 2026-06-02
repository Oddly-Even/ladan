/**
 * Unit coverage for markdown image rewriting + embeddable-text stripping.
 * Uses an in-memory fake `ImageSink` and a stubbed global `fetch` (restored
 * after each case) — no S3 / DB / network.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageSink } from "@/lib/files/asset-store";
import { embeddableText, rewriteMarkdownImages } from "@/lib/files/image-rewrite";

/** Fake sink: records what it stored and returns a deterministic fake asset URL. */
function fakeSink(): ImageSink & { calls: Array<{ mimeType: string; size: number }> } {
  const calls: Array<{ mimeType: string; size: number }> = [];
  let n = 0;
  return {
    calls,
    async store({ bytes, mimeType }) {
      calls.push({ mimeType, size: bytes.byteLength });
      const assetId = `asset-${++n}`;
      return { url: `http://localhost:3001/api/assets/${assetId}?sig=fake`, assetId };
    },
  };
}

const PNG_1PX_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("rewriteMarkdownImages", () => {
  it("rehosts a data-URI image and rewrites the src", async () => {
    const sink = fakeSink();
    const md = `Intro\n\n![a cat](data:image/png;base64,${PNG_1PX_B64})\n\nOutro`;
    const out = await rewriteMarkdownImages(md, sink);
    expect(sink.calls).toHaveLength(1);
    expect(sink.calls[0]!.mimeType).toBe("image/png");
    expect(out).toContain("![a cat](http://localhost:3001/api/assets/asset-1?sig=fake)");
    expect(out).not.toContain("data:image/png");
    expect(out).toContain("Intro");
    expect(out).toContain("Outro");
  });

  it("preserves a title suffix when rewriting", async () => {
    const sink = fakeSink();
    const md = `![alt](data:image/png;base64,${PNG_1PX_B64} "the title")`;
    const out = await rewriteMarkdownImages(md, sink);
    expect(out).toBe('![alt](http://localhost:3001/api/assets/asset-1?sig=fake "the title")');
  });

  it("is idempotent — leaves already-rehosted asset URLs untouched", async () => {
    const sink = fakeSink();
    const md = "![x](http://localhost:3001/api/assets/asset-9?sig=abc)";
    const out = await rewriteMarkdownImages(md, sink);
    expect(sink.calls).toHaveLength(0);
    expect(out).toBe(md);
  });

  it("leaves relative paths and non-image data URIs untouched", async () => {
    const sink = fakeSink();
    const md = "![rel](./images/local.png)\n\n![txt](data:text/plain;base64,aGk=)";
    const out = await rewriteMarkdownImages(md, sink);
    expect(sink.calls).toHaveLength(0);
    expect(out).toBe(md);
  });

  it("rehosts a remote image via stubbed fetch (public IP, image content-type)", async () => {
    const sink = fakeSink();
    const png = Buffer.from(PNG_1PX_B64, "base64");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        headers: new Headers({ "content-type": "image/png", "content-length": String(png.length) }),
        arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
      })),
    );
    // 93.184.216.34 is a public IP literal → bypasses DNS, passes the SSRF guard.
    const md = "![remote](http://93.184.216.34/cat.png)";
    const out = await rewriteMarkdownImages(md, sink);
    expect(sink.calls).toHaveLength(1);
    expect(out).toContain("/api/assets/asset-1?sig=fake");
  });

  it("refuses a loopback target (SSRF guard) and leaves the URL", async () => {
    const sink = fakeSink();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const md = "![evil](http://127.0.0.1/secret.png)";
    const out = await rewriteMarkdownImages(md, sink);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sink.calls).toHaveLength(0);
    expect(out).toBe(md);
  });

  it("leaves the URL when the remote content-type isn't an image", async () => {
    const sink = fakeSink();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        headers: new Headers({ "content-type": "text/html" }),
        arrayBuffer: async () => new ArrayBuffer(8),
      })),
    );
    const md = "![x](http://93.184.216.34/page.html)";
    const out = await rewriteMarkdownImages(md, sink);
    expect(sink.calls).toHaveLength(0);
    expect(out).toBe(md);
  });
});

describe("embeddableText", () => {
  it("collapses an image to its alt text", () => {
    expect(embeddableText("See ![a wiring diagram](http://x/api/assets/a?sig=s) here")).toBe(
      "See a wiring diagram here",
    );
  });

  it("drops an image with no alt and collapses the blank line", () => {
    const text = "Step one\n\n![](http://x/api/assets/a?sig=s)\n\nStep two";
    expect(embeddableText(text)).toBe("Step one\n\nStep two");
  });

  it("leaves text without images unchanged", () => {
    expect(embeddableText("plain text only")).toBe("plain text only");
  });
});
