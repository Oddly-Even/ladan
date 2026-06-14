import { describe, expect, it } from "vitest";

import { isChatBaseModel } from "@/lib/openwebui/model-filter";

describe("isChatBaseModel", () => {
  it("keeps chat/completion models", () => {
    for (const id of [
      "gemma4-31b-it",
      "gemma3-27b-it",
      "gpt-oss-120b",
      "llama3.3-70b",
      "mistral-large",
    ]) {
      expect(isChatBaseModel({ id })).toBe(true);
    }
  });

  it("drops embedding, audio, image, rerank and object-detection models", () => {
    for (const id of [
      "multilingual-e5-large",
      "multilingual-e5-large-instruct",
      "kb-whisper-large",
      "flux2-klein-9b",
      "gdm-image",
      "text-embedding-3-large",
      "bge-reranker-v2",
      "nomic-embed-text",
      "stable-diffusion-xl",
      "kb-tts",
      "yolo",
    ]) {
      expect(isChatBaseModel({ id })).toBe(false);
    }
  });

  it("matches against the display name too", () => {
    expect(isChatBaseModel({ id: "m1", name: "KB Whisper Large" })).toBe(false);
    expect(isChatBaseModel({ id: "m2", name: "Gemma 4 31B Instruct" })).toBe(true);
  });
});
