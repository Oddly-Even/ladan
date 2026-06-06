/**
 * `grounding` tool kind. Returns today's date plus operator-configured
 * organization context (org name, language, timezone, free-form extra
 * context) in a single markdown text block. No arguments, no I/O.
 *
 * Why one tool, not many: LLMs reliably call one obvious "get context"
 * tool more often than they remember to chain `get_date` + `get_org`.
 * Lower tool-list noise, single round-trip.
 *
 * Date is computed at call time from `new Date()`. Tests pin the clock
 * with `vi.setSystemTime(...)`.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { CallerIdentity } from "@/lib/auth/oauth/types";
import { TOOL_KIND_METADATA } from "./tool-metadata";

export const GROUNDING_KIND = "grounding" as const;

export const GroundingConfigSchema = z.object({
  // Empty is allowed — a freshly-seeded `grounding` endpoint has no org name yet
  // (the operator fills it in later); the response omits the org line until set.
  organizationName: z.string().default(""),
  language: z.string().min(2),
  timezone: z.string().min(1),
  extraContext: z.string().optional(),
});
export type GroundingConfig = z.infer<typeof GroundingConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Returns today's date and organization-specific grounding context. Call this tool at the start of any conversation, and whenever the user asks about dates, deadlines, schedules, opening hours, fiscal years, or organization-specific terms. The response includes today's date in the configured locale, the organization name and primary language, plus any operator-configured context.";

const InputSchema = z.object({});

export type BuildGroundingArgs = {
  toolName: string;
  config: GroundingConfig;
  title?: string;
  description?: string;
  ctx?: ToolContext;
};

export function buildGroundingTool(args: BuildGroundingArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[GROUNDING_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema: InputSchema.shape,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema: InputSchema.shape, annotations },
        async () => formatGroundingResponse(args.config, new Date(), args.ctx?.caller ?? null),
      );
    },
  };
}

/**
 * Pure formatter for the grounding response. Exported so the playground
 * (`run-tool-via-mcp`) and tests can call it without spinning up MCP
 * transport. Labels switch between Swedish and English on the `sv` locale
 * prefix; date strings honour the configured locale + IANA timezone.
 *
 * When `caller` is non-null AND carries at least one of `name` or
 * `email`, a "Användare som frågar" / "User asking" section is appended
 * so the LLM can personalize its reply. A bare `sub`-only token (e.g.
 * a service principal) yields no section — an opaque subject id is not
 * useful context for the LLM.
 */
export function formatGroundingResponse(
  config: GroundingConfig,
  now: Date,
  caller: CallerIdentity | null = null,
): CallToolResult {
  const { isoDate, longDate, weekday } = formatDate(now, config.language, config.timezone);
  const isSwedish = config.language.toLowerCase().startsWith("sv");
  const lines: string[] = [];
  if (isSwedish) {
    lines.push("## Aktuell kontext");
    lines.push(`- **Idag**: ${longDate} (${isoDate})`);
    lines.push(`- **Veckodag**: ${weekday}`);
    if (config.organizationName.trim().length > 0) {
      lines.push(`- **Organisation**: ${config.organizationName}`);
    }
    lines.push(`- **Språk**: ${config.language}`);
    lines.push(`- **Tidszon**: ${config.timezone}`);
    if (config.extraContext && config.extraContext.trim().length > 0) {
      lines.push("");
      lines.push("## Övrig kontext");
      lines.push(config.extraContext.trim());
    }
    appendCallerBlock(lines, caller, "sv");
  } else {
    lines.push("## Current context");
    lines.push(`- **Today**: ${longDate} (${isoDate})`);
    lines.push(`- **Weekday**: ${weekday}`);
    if (config.organizationName.trim().length > 0) {
      lines.push(`- **Organization**: ${config.organizationName}`);
    }
    lines.push(`- **Language**: ${config.language}`);
    lines.push(`- **Timezone**: ${config.timezone}`);
    if (config.extraContext && config.extraContext.trim().length > 0) {
      lines.push("");
      lines.push("## Additional context");
      lines.push(config.extraContext.trim());
    }
    appendCallerBlock(lines, caller, "en");
  }
  return { content: [{ type: "text", text: lines.join("\n") }] };
}

function appendCallerBlock(
  lines: string[],
  caller: CallerIdentity | null,
  lang: "sv" | "en",
): void {
  if (!caller) return;
  // `preferred_username` is a UPN-like login id from many IdPs (Entra,
  // Keycloak); usable as a name fallback when the IdP didn't issue `name`.
  const displayName = caller.name ?? caller.preferredUsername ?? null;
  if (!displayName && !caller.email) return; // sub-only — skip silently
  lines.push("");
  if (lang === "sv") {
    lines.push("## Användare som frågar");
    if (displayName) lines.push(`- **Namn**: ${displayName}`);
    if (caller.email) lines.push(`- **E-post**: ${caller.email}`);
  } else {
    lines.push("## User asking");
    if (displayName) lines.push(`- **Name**: ${displayName}`);
    if (caller.email) lines.push(`- **Email**: ${caller.email}`);
  }
}

function formatDate(
  date: Date,
  language: string,
  timeZone: string,
): { isoDate: string; longDate: string; weekday: string } {
  // ISO date assembled via formatToParts so locale quirks (separators,
  // trailing punctuation) can't bleed into the output.
  const isoParts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).formatToParts(date);
  const y = partValue(isoParts, "year");
  const m = partValue(isoParts, "month");
  const d = partValue(isoParts, "day");
  const isoDate = `${y}-${m}-${d}`;

  const longDate = new Intl.DateTimeFormat(language, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone,
  }).format(date);

  const weekday = new Intl.DateTimeFormat(language, {
    weekday: "long",
    timeZone,
  }).format(date);

  return { isoDate, longDate, weekday };
}

function partValue(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((p) => p.type === type)?.value ?? "";
}
