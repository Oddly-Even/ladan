/**
 * Maps an Eneo assistant onto the vendor-neutral `SteeringHost` the steering
 * prompt builder understands (`src/lib/mcp/steering-prompt.ts`), so the block we
 * write into that assistant coexists with what Eneo already gives it.
 *
 * The three things Eneo brings that the copy-paste prompt cannot assume:
 *
 *  1. **Its own on-demand knowledge retrieval.** An assistant with attached
 *     knowledge in `knowledge_mode: "tool"` gets a loopback MCP server exposing
 *     `search_knowledge` / `read_source` / `describe_source` /
 *     `list_knowledge_sources`, plus a system-prompt block declaring those take
 *     precedence over every other server's tools. Ladan ships a `search_knowledge`
 *     of its own, so without deference the two compete for the same questions.
 *  2. **A tool namespace.** Eneo proxies a remote server's tools under
 *     `{sanitized_server_name}__{tool}`, so the bare names our add-ons spell match
 *     nothing literally.
 *  3. **Its own persona.** Our block is appended AFTER the operator's prompt, so
 *     an identity sentence there would win on recency.
 *
 * Read from the assistant we already fetch during provisioning — no extra call.
 * Vendor-specific by construction; the core builder stays Eneo-agnostic.
 */

import type { SteeringHost } from "@/lib/mcp/steering-prompt";
import type { EneoAssistant } from "./client";

/**
 * The built-in knowledge tools Eneo's loopback server exposes, spelled in the
 * proxy-prefixed form the model actually sees. Naming them lets the steering
 * block point at the real tools instead of gesturing at "the assistant's own".
 */
const ENEO_KNOWLEDGE_TOOLS = [
  "knowledge__search_knowledge",
  "knowledge__describe_source",
  "knowledge__read_source",
  "knowledge__list_knowledge_sources",
] as const;

/**
 * Predict the prefix Eneo gives this server's tools. Mirrors Eneo's
 * `_sanitize_name(server.name.lower())` in its MCP proxy session: everything
 * outside `[a-zA-Z0-9_-]` becomes `_`, and a name that is empty or starts with a
 * digit is prefixed `t_`. We choose the registered name, so the result is exact.
 */
export function eneoToolPrefix(serverName: string): string {
  // Iterate by CODE POINT: Python's re.sub replaces one character per match, so
  // an astral character (emoji) yields one underscore there and would yield two
  // from a UTF-16 regex here.
  const sanitized = [...serverName.toLowerCase()]
    .map((ch) => (/^[a-zA-Z0-9_-]$/.test(ch) ? ch : "_"))
    .join("");
  if (!sanitized || /^[0-9]/.test(sanitized)) return `t_${sanitized}`;
  return sanitized;
}

/**
 * Labels for the assistant's own knowledge sources, mirroring Eneo's
 * `knowledge_source_labels()` so the two prompt blocks name the same things the
 * same way. Unnamed entries are skipped rather than rendered as `''`.
 */
function ownKnowledgeLabels(assistant: EneoAssistant): string[] {
  const labels: string[] = [];
  for (const c of assistant.groups ?? []) {
    if (c.name) labels.push(`Collection '${c.name}'`);
  }
  for (const w of assistant.websites ?? []) {
    const name = w.name || w.url;
    if (name) labels.push(`Website '${name}'`);
  }
  for (const k of assistant.integration_knowledge_list ?? []) {
    if (k.name) labels.push(`Integration '${k.name}'`);
  }
  return labels;
}

/**
 * The GRANT-derived half of the host descriptor — everything Ladan itself
 * controls, with no reads of the remote assistant. `serverName` is the name we
 * register the Ladan server under in Eneo (it drives both the label and the tool
 * prefix). Split out so the drift fingerprint
 * (`src/lib/grants/provision-fingerprint.ts`) can canonicalize exactly the parts
 * that change when the GRANT changes, without a network read.
 */
export function eneoSteeringHostBase(serverName: string): SteeringHost {
  return {
    serverLabel: serverName,
    toolNamePrefix: eneoToolPrefix(serverName),
    ownKnowledge: "none",
    // Eneo mints a signed download URL for any attachment whose original is
    // durably stored, and tells the model to hand it to a URL-accepting tool.
    // Eneo 2.2+ always keeps the original (ships with S3 object storage), but
    // the connected version is invisible from here, so the prompt wording
    // stays conditional ("may come with").
    fileReferenceUrls: true,
  };
}

/**
 * Build the full host descriptor for an Eneo assistant: the grant-derived base
 * plus what the assistant currently holds itself.
 */
export function eneoSteeringHost(assistant: EneoAssistant, serverName: string): SteeringHost {
  const labels = ownKnowledgeLabels(assistant);
  // No attached knowledge means no built-in knowledge tools and no injected
  // passages; the precedence rule still ships, because the operator can attach a
  // collection tomorrow and this pushed text does not refresh itself.
  const ownKnowledge =
    labels.length === 0 ? "none" : assistant.knowledge_mode === "tool" ? "tools" : "injected";

  return {
    ...eneoSteeringHostBase(serverName),
    ownKnowledge,
    ...(ownKnowledge === "tools"
      ? { ownKnowledgeToolNames: [...ENEO_KNOWLEDGE_TOOLS], ownKnowledgeLabels: labels }
      : {}),
  };
}
