/**
 * Capability taxonomy — the kind→bundle map and the per-request filter predicate
 * that a scoped `api_key` uses to expose only the tool bundles it was granted.
 */
import { describe, expect, it } from "vitest";

import {
  CAPABILITIES,
  capabilityForToolKind,
  toolKindAllowedByCapabilities,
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

  it("maps the whole file-workbench cluster to file_workbench (all-or-nothing)", () => {
    for (const kind of [
      "file_workbench_ingest_url",
      "file_workbench_qa",
      "file_workbench_summarize",
      "file_workbench_list_files",
      "file_workbench_delete_file",
      "file_workbench_transcribe",
      "file_workbench_audio_metadata",
      "file_workbench_inspect_table",
      "file_workbench_query_table",
    ]) {
      expect(capabilityForToolKind(kind)).toBe("file_workbench");
    }
  });

  it("maps durable file ingest to its own `ingest` bundle (≠ file_workbench)", () => {
    expect(capabilityForToolKind("ingest_collection_file")).toBe("ingest");
  });

  it("maps the meta-tools to their own `introspection` bundle (≠ knowledge)", () => {
    expect(capabilityForToolKind("get_lineage")).toBe("introspection");
    expect(capabilityForToolKind("estimate_cost")).toBe("introspection");
    // A knowledge-only grant must NOT silently grow them.
    expect(toolKindAllowedByCapabilities("get_lineage", ["knowledge"])).toBe(false);
    expect(toolKindAllowedByCapabilities("estimate_cost", ["knowledge"])).toBe(false);
    expect(toolKindAllowedByCapabilities("get_lineage", ["introspection"])).toBe(true);
  });

  it("maps the standalone bundles", () => {
    expect(capabilityForToolKind("deep_retrieve")).toBe("deep_retrieve");
    expect(capabilityForToolKind("overview")).toBe("overview");
    expect(capabilityForToolKind("search_feeds")).toBe("feeds");
    expect(capabilityForToolKind("search_eservices")).toBe("eservices");
  });

  it("returns null for always-on / privileged kinds (not capability-gated)", () => {
    for (const kind of [
      "grounding",
      "ask_user",
      "apps_demo_greeting",
      "management_op",
      "openwebui_op",
      "unknown_future_kind",
    ]) {
      expect(capabilityForToolKind(kind)).toBeNull();
    }
  });
});

describe("toolKindAllowedByCapabilities", () => {
  it("a null ceiling (unscoped/legacy key) allows everything", () => {
    expect(toolKindAllowedByCapabilities("search_knowledge", null)).toBe(true);
    expect(toolKindAllowedByCapabilities("file_workbench_ingest_url", null)).toBe(true);
    expect(toolKindAllowedByCapabilities("search_feeds", null)).toBe(true);
  });

  it("a knowledge-only ceiling keeps knowledge tools and drops file_workbench + feeds", () => {
    const allowed = ["knowledge"] as const;
    expect(toolKindAllowedByCapabilities("search_knowledge", allowed)).toBe(true);
    expect(toolKindAllowedByCapabilities("browse_documents", allowed)).toBe(true);
    expect(toolKindAllowedByCapabilities("file_workbench_ingest_url", allowed)).toBe(false);
    expect(toolKindAllowedByCapabilities("file_workbench_qa", allowed)).toBe(false);
    expect(toolKindAllowedByCapabilities("search_feeds", allowed)).toBe(false);
  });

  it("always-on kinds pass through even under a restrictive ceiling", () => {
    expect(toolKindAllowedByCapabilities("grounding", ["knowledge"])).toBe(true);
    expect(toolKindAllowedByCapabilities("ask_user", ["feeds"])).toBe(true);
  });

  it("CAPABILITIES is the closed enum the schemas validate against", () => {
    expect([...CAPABILITIES].sort()).toEqual(
      [
        "deep_research",
        "deep_retrieve",
        "eservices",
        "feeds",
        "file_workbench",
        "ingest",
        "introspection",
        "knowledge",
        "overview",
      ].sort(),
    );
  });
});
