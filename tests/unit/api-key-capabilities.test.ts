/**
 * Capability taxonomy — the kind→bundle map and the per-request filter predicate
 * that a scoped `api_key` uses to expose only the tool bundles it was granted.
 */
import { describe, expect, it } from "vitest";

import {
  anyToolKindAllowedByCapabilities,
  CAPABILITIES,
  capabilityForToolKind,
  pruneUnsatisfiedCapabilities,
  toolKindAllowedByCapabilities,
  unsatisfiedCapabilityDependencies,
} from "@/lib/mcp/tools/capabilities";

describe("capabilityForToolKind", () => {
  it("maps the knowledge read cluster to the knowledge bundle", () => {
    for (const kind of [
      "search_knowledge",
      "browse_documents",
      "get_document",
      "list_recent_changes",
    ]) {
      expect(capabilityForToolKind(kind)).toBe("knowledge");
    }
  });

  it("maps the file-workbench cluster to file_workbench (all-or-nothing)", () => {
    for (const kind of [
      "ingest_url",
      "file_workbench_qa",
      "file_workbench_summarize",
      "list_files",
      "delete_file",
      "file_workbench_inspect_table",
      "file_workbench_query_table",
    ]) {
      expect(capabilityForToolKind(kind)).toBe("file_workbench");
    }
  });

  it("maps the audio tools to their own standalone `audio` bundle (≠ file_workbench)", () => {
    // transcribe starts a per-minute billed provider call — a "files" grant
    // must not silently include metered speech-to-text.
    expect(capabilityForToolKind("audio_transcribe")).toBe("audio");
    expect(capabilityForToolKind("audio_get_transcript")).toBe("audio");
    expect(capabilityForToolKind("audio_metadata")).toBe("audio");
    expect(toolKindAllowedByCapabilities("audio_transcribe", ["file_workbench"])).toBe(false);
    expect(toolKindAllowedByCapabilities("audio_get_transcript", ["file_workbench"])).toBe(false);
    expect(toolKindAllowedByCapabilities("audio_transcribe", ["audio"])).toBe(true);
    expect(toolKindAllowedByCapabilities("audio_get_transcript", ["audio"])).toBe(true);
  });

  it("the session-file plumbing belongs to BOTH file_workbench and audio (ANY-OF)", () => {
    // An audio-only grant must be self-sufficient: ingest → list → transcribe.
    for (const kind of ["ingest_url", "list_files", "delete_file"]) {
      expect(toolKindAllowedByCapabilities(kind, ["audio"])).toBe(true);
      expect(toolKindAllowedByCapabilities(kind, ["file_workbench"])).toBe(true);
      expect(toolKindAllowedByCapabilities(kind, ["knowledge"])).toBe(false);
    }
    // qa/summarize work over transcripts too, so an audio-only grant keeps them…
    expect(toolKindAllowedByCapabilities("file_workbench_qa", ["audio"])).toBe(true);
    expect(toolKindAllowedByCapabilities("file_workbench_summarize", ["audio"])).toBe(true);
    // …but they still group under file_workbench (primary = first bundle)…
    expect(capabilityForToolKind("file_workbench_qa")).toBe("file_workbench");
    expect(capabilityForToolKind("file_workbench_summarize")).toBe("file_workbench");
    // …and the tabular tools stay file_workbench-only.
    expect(toolKindAllowedByCapabilities("file_workbench_query_table", ["audio"])).toBe(false);
    expect(toolKindAllowedByCapabilities("file_workbench_inspect_table", ["audio"])).toBe(false);
  });

  it("maps durable file ingest to its own `ingest` bundle (≠ file_workbench)", () => {
    expect(capabilityForToolKind("ingest_collection_file")).toBe("ingest");
  });

  it("maps the collection dataset tools to their own `tabular` bundle (≠ file_workbench)", () => {
    // Collection-scoped DuckDB over csv/xlsx files that live IN collections.
    // Not file_workbench (that bundle grants session intake) and not
    // knowledge (a "Kunskap"-scoped grant must not silently grow SQL).
    for (const kind of ["list_datasets", "inspect_dataset", "query_dataset", "assert_dataset"]) {
      expect(capabilityForToolKind(kind)).toBe("tabular");
      expect(toolKindAllowedByCapabilities(kind, ["tabular"])).toBe(true);
      expect(toolKindAllowedByCapabilities(kind, ["file_workbench"])).toBe(false);
      expect(toolKindAllowedByCapabilities(kind, ["knowledge"])).toBe(false);
      expect(toolKindAllowedByCapabilities(kind, null)).toBe(true);
    }
  });

  it("maps the meta-tools to their own `introspection` bundle (≠ knowledge)", () => {
    expect(capabilityForToolKind("get_lineage")).toBe("introspection");
    expect(capabilityForToolKind("estimate_cost")).toBe("introspection");
    // A knowledge-only grant must NOT silently grow them.
    expect(toolKindAllowedByCapabilities("get_lineage", ["knowledge"])).toBe(false);
    expect(toolKindAllowedByCapabilities("estimate_cost", ["knowledge"])).toBe(false);
    expect(toolKindAllowedByCapabilities("get_lineage", ["knowledge", "introspection"])).toBe(true);
  });

  it("maps the standalone bundles", () => {
    expect(capabilityForToolKind("deep_retrieve")).toBe("deep_retrieve");
    expect(capabilityForToolKind("overview")).toBe("overview");
    expect(capabilityForToolKind("search_feeds")).toBe("feeds");
    expect(capabilityForToolKind("search_eservices")).toBe("eservices");
  });

  it("returns null for always-on kinds (not capability-gated)", () => {
    for (const kind of ["grounding", "ask_user", "apps_demo_greeting", "unknown_future_kind"]) {
      expect(capabilityForToolKind(kind)).toBeNull();
    }
  });

  it("maps the privileged control planes to explicit-only capabilities", () => {
    expect(capabilityForToolKind("management_op")).toBe("management");
    expect(capabilityForToolKind("openwebui_op")).toBe("openwebui_admin");
  });
});

describe("toolKindAllowedByCapabilities", () => {
  it("a null ceiling (unscoped/legacy key) allows every implicit bundle", () => {
    expect(toolKindAllowedByCapabilities("search_knowledge", null)).toBe(true);
    expect(toolKindAllowedByCapabilities("ingest_url", null)).toBe(true);
    expect(toolKindAllowedByCapabilities("search_feeds", null)).toBe(true);
  });

  it("a null ceiling NEVER allows the explicit-only control planes", () => {
    expect(toolKindAllowedByCapabilities("management_op", null)).toBe(false);
    expect(toolKindAllowedByCapabilities("openwebui_op", null)).toBe(false);
  });

  it("explicit-only capabilities require literal membership", () => {
    expect(toolKindAllowedByCapabilities("management_op", ["management"])).toBe(true);
    expect(toolKindAllowedByCapabilities("openwebui_op", ["openwebui_admin"])).toBe(true);
    expect(toolKindAllowedByCapabilities("management_op", ["knowledge"])).toBe(false);
    expect(toolKindAllowedByCapabilities("openwebui_op", ["management"])).toBe(false);
  });

  it("a knowledge-only ceiling keeps knowledge tools and drops file_workbench + feeds", () => {
    const allowed = ["knowledge"] as const;
    expect(toolKindAllowedByCapabilities("search_knowledge", allowed)).toBe(true);
    expect(toolKindAllowedByCapabilities("browse_documents", allowed)).toBe(true);
    expect(toolKindAllowedByCapabilities("ingest_url", allowed)).toBe(false);
    expect(toolKindAllowedByCapabilities("file_workbench_qa", allowed)).toBe(false);
    expect(toolKindAllowedByCapabilities("search_feeds", allowed)).toBe(false);
  });

  it("always-on kinds pass through even under a restrictive ceiling", () => {
    expect(toolKindAllowedByCapabilities("grounding", ["knowledge"])).toBe(true);
    expect(toolKindAllowedByCapabilities("ask_user", ["feeds"])).toBe(true);
  });

  it("a dangling introspection grant blocks its tools (legacy-row backstop)", () => {
    // introspection present but no retrieval bundle — the AND-gate refuses.
    const dangling = ["introspection"] as const;
    expect(toolKindAllowedByCapabilities("get_lineage", dangling)).toBe(false);
    expect(toolKindAllowedByCapabilities("estimate_cost", dangling)).toBe(false);
    // Any single retrieval bundle satisfies the ANY-OF requirement.
    expect(toolKindAllowedByCapabilities("get_lineage", ["deep_research", "introspection"])).toBe(
      true,
    );
    expect(toolKindAllowedByCapabilities("estimate_cost", ["overview", "introspection"])).toBe(
      true,
    );
    // Null ceiling (unscoped key) is unaffected by the graph.
    expect(toolKindAllowedByCapabilities("get_lineage", null)).toBe(true);
  });

  it("unsatisfiedCapabilityDependencies reports the violations in a set", () => {
    expect(unsatisfiedCapabilityDependencies(["knowledge"])).toEqual([]);
    expect(unsatisfiedCapabilityDependencies(["knowledge", "introspection"])).toEqual([]);
    expect(unsatisfiedCapabilityDependencies(["introspection"])).toEqual([
      {
        capability: "introspection",
        requiresAnyOf: ["knowledge", "deep_retrieve", "overview", "deep_research"],
      },
    ]);
    expect(unsatisfiedCapabilityDependencies(["introspection", "file_workbench"])).toHaveLength(1);
  });

  it("pruneUnsatisfiedCapabilities drops dependents whose prerequisites are absent", () => {
    expect(pruneUnsatisfiedCapabilities(["knowledge", "introspection"])).toEqual([
      "knowledge",
      "introspection",
    ]);
    expect(pruneUnsatisfiedCapabilities(["introspection", "file_workbench"])).toEqual([
      "file_workbench",
    ]);
    expect(pruneUnsatisfiedCapabilities([])).toEqual([]);
  });

  it("anyToolKindAllowedByCapabilities says whether a grant reaches a tool surface", () => {
    const managementSurface = ["management_op"];
    // Neither a null ceiling nor a scoped one without `management` reaches the
    // control plane — the endpoint page must not list such grants there.
    expect(anyToolKindAllowedByCapabilities(managementSurface, null)).toBe(false);
    expect(anyToolKindAllowedByCapabilities(managementSurface, ["knowledge", "feeds"])).toBe(false);
    expect(anyToolKindAllowedByCapabilities(managementSurface, ["management"])).toBe(true);

    const knowledgeSurface = ["search_knowledge", "search_feeds"];
    expect(anyToolKindAllowedByCapabilities(knowledgeSurface, null)).toBe(true);
    expect(anyToolKindAllowedByCapabilities(knowledgeSurface, ["feeds"])).toBe(true);
    expect(anyToolKindAllowedByCapabilities(knowledgeSurface, ["eservices"])).toBe(false);

    expect(anyToolKindAllowedByCapabilities([], null)).toBe(false);
  });

  it("CAPABILITIES is the closed enum the schemas validate against", () => {
    expect([...CAPABILITIES].sort()).toEqual(
      [
        "audio",
        "dataportal",
        "deep_research",
        "deep_retrieve",
        "eservices",
        "feeds",
        "file_workbench",
        "ingest",
        "introspection",
        "knowledge",
        "management",
        "openwebui_admin",
        "overview",
        "tabular",
      ].sort(),
    );
  });
});
