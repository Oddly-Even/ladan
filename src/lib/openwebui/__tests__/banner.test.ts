import { describe, expect, it, vi } from "vitest";
import type { OpenWebUiBanner, OpenWebUiClient } from "@/lib/openwebui/client";
import { clearKnowledgeBanner, setKnowledgeBanner } from "@/lib/openwebui/banner";

function clientWith(banners: OpenWebUiBanner[]) {
  const setBanners = vi.fn(async (b: OpenWebUiBanner[]) => b);
  const client = {
    getBanners: vi.fn(async () => banners),
    setBanners,
  } as unknown as OpenWebUiClient;
  return { client, setBanners };
}

describe("knowledge banner reconciliation", () => {
  it("appends Ladan's banner while leaving foreign banners untouched", async () => {
    const { client, setBanners } = clientWith([{ id: "foreign", content: "keep me" }]);
    await setKnowledgeBanner(client, { id: "ladan-knowledge-base", content: "hello" });

    const posted = setBanners.mock.calls[0]![0];
    expect(posted.map((b) => b.id)).toEqual(["foreign", "ladan-knowledge-base"]);
    const ladan = posted.find((b) => b.id === "ladan-knowledge-base")!;
    expect(ladan.content).toBe("hello");
    expect(ladan.type).toBe("info");
    expect(ladan.dismissible).toBe(true);
  });

  it("replaces an existing Ladan banner in place (no duplicate)", async () => {
    const { client, setBanners } = clientWith([
      { id: "foreign", content: "keep me" },
      { id: "ladan-knowledge-base", content: "old" },
    ]);
    await setKnowledgeBanner(client, { id: "ladan-knowledge-base", content: "new" });

    const posted = setBanners.mock.calls[0]![0];
    expect(posted.filter((b) => b.id === "ladan-knowledge-base")).toHaveLength(1);
    expect(posted.find((b) => b.id === "ladan-knowledge-base")!.content).toBe("new");
  });

  it("clear removes only Ladan's banner; no POST when it isn't present", async () => {
    const present = clientWith([
      { id: "foreign", content: "keep" },
      { id: "ladan-knowledge-base", content: "x" },
    ]);
    await clearKnowledgeBanner(present.client, "ladan-knowledge-base");
    expect(present.setBanners.mock.calls[0]![0].map((b) => b.id)).toEqual(["foreign"]);

    const absent = clientWith([{ id: "foreign", content: "keep" }]);
    await clearKnowledgeBanner(absent.client, "ladan-knowledge-base");
    expect(absent.setBanners).not.toHaveBeenCalled();
  });
});
