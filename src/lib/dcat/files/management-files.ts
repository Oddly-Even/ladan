/**
 * Files provider for the management template: generated operator exports.
 * Access control is the endpoint's own auth (management endpoints are
 * api_key/admin-scoped), the same trust boundary as the management tools.
 *
 *   exports/users.csv       operator accounts (no credentials)
 *   exports/settings.json   non-secret deployment settings snapshot
 */
import { createHash } from "node:crypto";
import { listUsers } from "@/lib/auth/users";
import { loadConfig } from "@/lib/config";
import type { EndpointFile, EndpointFileContent, EndpointFilesProvider } from "./types";

function csvCell(value: string | null): string {
  const v = value ?? "";
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

async function usersCsv(): Promise<{ body: string; modifiedAt: Date | null }> {
  const users = await listUsers();
  const header = "username,display_name,email,role,source,disabled,last_login_at,created_at";
  const rows = users.map((u) =>
    [
      csvCell(u.username),
      csvCell(u.displayName),
      csvCell(u.email),
      csvCell(u.role),
      csvCell(u.source),
      u.disabledAt ? "true" : "false",
      u.lastLoginAt?.toISOString() ?? "",
      u.createdAt.toISOString(),
    ].join(","),
  );
  const modifiedAt = users.reduce<Date | null>((max, u) => {
    const candidates = [u.createdAt, u.lastLoginAt, u.disabledAt].filter((d): d is Date =>
      Boolean(d),
    );
    for (const d of candidates) if (!max || d > max) max = d;
    return max;
  }, null);
  return { body: `${header}\n${rows.join("\n")}\n`, modifiedAt };
}

function settingsJson(): string {
  const config = loadConfig();
  // Non-secret deployment facts only — never credentials or keys.
  return `${JSON.stringify(
    {
      publicBaseUrl: config.PUBLIC_BASE_URL,
      defaultLocale: config.MCP_DEFAULT_LOCALE,
    },
    null,
    2,
  )}\n`;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const managementFilesProvider: EndpointFilesProvider = {
  async list(): Promise<EndpointFile[]> {
    const users = await usersCsv();
    const settings = settingsJson();
    return [
      {
        path: ["exports", "users.csv"],
        title: "Operator accounts",
        description: "All operator accounts in this Ladan deployment (no credentials).",
        mediaType: "text/csv",
        sizeBytes: Buffer.byteLength(users.body),
        modifiedAt: users.modifiedAt,
        contentHash: sha256(users.body),
      },
      {
        path: ["exports", "settings.json"],
        title: "Deployment settings",
        description: "Non-secret deployment settings snapshot.",
        mediaType: "application/json",
        sizeBytes: Buffer.byteLength(settings),
        modifiedAt: null,
        contentHash: sha256(settings),
      },
    ];
  },
  async open(_params, path): Promise<EndpointFileContent | null> {
    const key = path.join("/");
    if (key === "exports/users.csv") {
      const users = await usersCsv();
      return { mediaType: "text/csv", body: users.body };
    }
    if (key === "exports/settings.json") {
      return { mediaType: "application/json", body: settingsJson() };
    }
    return null;
  },
};
