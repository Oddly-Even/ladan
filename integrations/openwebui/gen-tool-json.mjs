#!/usr/bin/env bun
/**
 * Regenerates `ladan_file_bridge.owui-tool.json` from `ladan_file_bridge.py` so the
 * one-click OpenWebUI import (Workspace ▸ Tools ▸ Import) stays in sync with the
 * tool source. Run after editing the .py:
 *
 *   bun integrations/openwebui/gen-tool-json.mjs
 *
 * `specs` are intentionally empty — OpenWebUI re-derives them from `content` on
 * import. `valves` and access are NOT exported (they're per-instance runtime
 * config); set them in the OpenWebUI UI after importing.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const content = readFileSync(join(here, "ladan_file_bridge.py"), "utf8");

const tool = [
  {
    id: "ladan_file_bridge",
    user_id: "",
    name: "Ladan File Bridge",
    content,
    specs: [],
    meta: {
      description:
        "Stage a chat-attached file to Ladan so its ingest_urls tool can read it. " +
        "Call FIRST when the user attaches a document, then call ingest_urls with the returned URL.",
      manifest: {
        title: "Ladan File Bridge",
        author: "Oddly Even AB",
        author_url: "https://oddlyeven.se",
        version: "0.1.0",
        license: "MIT",
        requirements: "requests",
      },
    },
    access_grants: [],
    updated_at: 0,
    created_at: 0,
  },
];

writeFileSync(join(here, "ladan_file_bridge.owui-tool.json"), JSON.stringify(tool, null, 2) + "\n");
console.log("Regenerated ladan_file_bridge.owui-tool.json");
