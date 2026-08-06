/**
 * The input-path rule: which services need a durable corpus, and which work on
 * what the caller brings.
 *
 * This is the gate that made collection-less services possible, so the two
 * capability partitions are pinned exhaustively against `SERVICE_CAPABILITIES`.
 * A new bundle that lands in neither list is a real gap: the publish gate would
 * silently treat it as collection-less.
 */
import { describe, expect, it } from "vitest";

import { SERVICE_CAPABILITIES } from "@/lib/schemas/service";
import {
  COLLECTIONLESS_CAPABILITIES,
  COLLECTION_BACKED_CAPABILITIES,
  requiresCollections,
  resolveInputPaths,
  resolveRuntimePrerequisites,
} from "@/lib/services/input-paths";

describe("the capability partition", () => {
  it("covers every service capability exactly once", () => {
    const backed = new Set<string>(COLLECTION_BACKED_CAPABILITIES);
    const free = new Set<string>(COLLECTIONLESS_CAPABILITIES);
    const overlap = [...backed].filter((c) => free.has(c));
    expect(overlap).toEqual([]);
    expect([...backed, ...free].sort()).toEqual([...SERVICE_CAPABILITIES].sort());
  });
});

describe("requiresCollections", () => {
  it("is true as soon as ONE capability reads a durable corpus", () => {
    expect(requiresCollections(["knowledge"])).toBe(true);
    expect(requiresCollections(["file_workbench", "knowledge"])).toBe(true);
    expect(requiresCollections(["tabular"])).toBe(true);
  });

  it("is false for a purely caller-supplied behavior", () => {
    expect(requiresCollections(["file_workbench"])).toBe(false);
    expect(requiresCollections(["file_workbench", "audio"])).toBe(false);
    expect(requiresCollections(["dataportal"])).toBe(false);
  });

  it("is false for an empty declaration — nothing is being served yet", () => {
    expect(requiresCollections([])).toBe(false);
  });
});

describe("resolveInputPaths", () => {
  it("names the durable path and flags the missing corpus", () => {
    expect(resolveInputPaths(["knowledge"], 0)).toEqual({
      paths: ["durable"],
      missingCollections: true,
    });
    expect(resolveInputPaths(["knowledge"], 2)).toEqual({
      paths: ["durable"],
      missingCollections: false,
    });
  });

  it("a workbench-only service is never missing a corpus", () => {
    expect(resolveInputPaths(["file_workbench", "audio"], 0)).toEqual({
      paths: ["ephemeral"],
      missingCollections: false,
    });
  });

  it("open data is its own external path", () => {
    expect(resolveInputPaths(["dataportal"], 0).paths).toEqual(["external"]);
  });

  it("a mixed service opens every path it declares", () => {
    expect(resolveInputPaths(["knowledge", "file_workbench", "dataportal"], 1).paths).toEqual([
      "durable",
      "ephemeral",
      "external",
    ]);
  });
});

describe("resolveRuntimePrerequisites", () => {
  it("only names HARD gates — a model whose absence emits no tool at all", () => {
    // The synthesis ladder is all-or-nothing on the completion model.
    expect(resolveRuntimePrerequisites(["deep_retrieve"])).toEqual(["completion"]);
    expect(resolveRuntimePrerequisites(["overview"])).toEqual(["completion"]);
    expect(resolveRuntimePrerequisites(["deep_research"])).toEqual(["completion"]);
    // Plain retrieval needs no model beyond the collection's own.
    expect(resolveRuntimePrerequisites(["knowledge"])).toEqual([]);
  });

  it("the workbench needs an embedding model, not a completion one", () => {
    // Without a completion model the workbench still ingests, lists, deletes,
    // and queries tables — it only loses qa/summarize. Without a default
    // embedding model it is not built at all.
    expect(resolveRuntimePrerequisites(["file_workbench"])).toEqual(["embedding"]);
  });

  it("audio needs transcription on top of the workbench's embedding", () => {
    expect(resolveRuntimePrerequisites(["audio"]).sort()).toEqual(["embedding", "transcription"]);
  });

  it("is empty when nothing is declared", () => {
    expect(resolveRuntimePrerequisites([])).toEqual([]);
  });
});
