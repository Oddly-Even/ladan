/**
 * Thin wrapper around the MCP Inspector's non-interactive CLI mode
 * (`@modelcontextprotocol/inspector --cli`). Spawns the Inspector as a
 * child process pointed at a live streamable-HTTP endpoint and returns the
 * parsed JSON it prints to stdout. This is how we exercise our MCP server
 * with the canonical client tooling from inside the test suite.
 *
 * Note: tool-level failures (e.g. unknown tool, bad arguments) come back as
 * a normal result payload with `isError: true` and a zero exit code — only
 * connection/protocol failures exit non-zero.
 */
import { execFile } from "node:child_process";
import path from "node:path";

const INSPECTOR_BIN = path.join(process.cwd(), "node_modules", ".bin", "mcp-inspector");

export type InspectorMethod = "tools/list" | "tools/call" | "resources/list" | "prompts/list";

export type RunInspectorOptions = {
  /** Full endpoint URL of the MCP server, e.g. `http://127.0.0.1:PORT/mcp/slug`. */
  url: string;
  method: InspectorMethod;
  toolName?: string;
  toolArgs?: Record<string, string | number | boolean>;
  /** Extra HTTP headers, e.g. `{ Authorization: "Bearer …" }`. */
  headers?: Record<string, string>;
  timeoutMs?: number;
};

export type ToolSummary = { name: string; title?: string; description?: string };
export type ToolsListResult = { tools: ToolSummary[] };
export type ContentBlock = { type: string; text?: string; [k: string]: unknown };
export type ToolCallResult = { content: ContentBlock[]; isError?: boolean };

export async function runInspector(opts: RunInspectorOptions): Promise<unknown> {
  const args = ["--cli", opts.url, "--transport", "http", "--method", opts.method];
  if (opts.toolName) args.push("--tool-name", opts.toolName);
  for (const [key, value] of Object.entries(opts.toolArgs ?? {})) {
    args.push("--tool-arg", `${key}=${value}`);
  }
  for (const [key, value] of Object.entries(opts.headers ?? {})) {
    args.push("--header", `${key}: ${value}`);
  }

  const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>(
    (resolve, reject) => {
      execFile(
        INSPECTOR_BIN,
        args,
        { timeout: opts.timeoutMs ?? 30_000, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          // Non-zero exit (connection/protocol error). Surface stderr — but if
          // the process still emitted a JSON payload, prefer that for the caller.
          if (error && !stdout.trim()) {
            reject(new Error(`mcp-inspector failed: ${stderr || error.message}`));
            return;
          }
          resolve({ stdout, stderr });
        },
      );
    },
  );

  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    throw new Error(
      `mcp-inspector produced non-JSON output.\nstdout:\n${stdout}\nstderr:\n${stderr}`,
    );
  }
}
