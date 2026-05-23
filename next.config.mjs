import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,

  // Crawlee + got-scraping + header-generator load JSON data files via
  // `fs.readFileSync` at runtime (browser-fingerprint headers, robots.txt
  // parser, sitemap parser, etc.). Bundling them rewrites the file paths
  // and the runtime reads break. Marking them external keeps them in
  // node_modules so the original on-disk layout is intact.
  //
  // Also covers `@node-rs/argon2` (native bindings — must not be bundled),
  // bullmq + ioredis (use Node net APIs that don't survive bundling on
  // server runtimes), and pino-pretty (CJS-only worker).
  serverExternalPackages: [
    "crawlee",
    "@crawlee/cheerio",
    "@crawlee/http",
    "@crawlee/basic",
    "@crawlee/core",
    "@crawlee/utils",
    "@crawlee/browser-pool",
    "@crawlee/puppeteer",
    "@crawlee/playwright",
    "header-generator",
    "got-scraping",
    "browser-pool",
    "fingerprint-generator",
    "fingerprint-injector",
    "@node-rs/argon2",
    "bullmq",
    "ioredis",
    "pino",
    "pino-pretty",
    "jsdom",
    "@mozilla/readability",
    "turndown",
    // File extraction (uploaded files): unpdf wraps pdfjs-dist; mammoth uses
    // native fs paths for embedded resources. Both must stay in node_modules.
    "unpdf",
    "pdfjs-dist",
    "mammoth",
    "@aws-sdk/client-s3",
    // DuckDB: native (.node) addon — `@duckdb/node-bindings` requires a
    // platform-specific binary that can't be bundled into the client (or
    // even into the Next server build) without rewriting the require paths.
    "@duckdb/node-api",
    "@duckdb/node-bindings",
    // ExcelJS: uses dynamic require() + streaming archive readers that
    // webpack mangles; keep it in node_modules so the import graph is
    // resolved at runtime.
    "exceljs",
    // OpenTelemetry SDK + auto-instrumentations require runtime module
    // resolution against node_modules; bundling breaks the patcher.
    "@opentelemetry/sdk-node",
    "@opentelemetry/sdk-logs",
    "@opentelemetry/sdk-metrics",
    "@opentelemetry/sdk-trace-node",
    "@opentelemetry/sdk-trace-base",
    "@opentelemetry/auto-instrumentations-node",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/exporter-metrics-otlp-http",
    "@opentelemetry/exporter-logs-otlp-http",
    "@opentelemetry/instrumentation",
    "@opentelemetry/resources",
    "@opentelemetry/semantic-conventions",
  ],

  experimental: {
    // Allow long-running streaming responses for the MCP route.
    // Defaults are usually fine; pinned here for clarity.
  },

  // Public `/.well-known/*` URLs that need to be reachable at the literal
  // path the spec/clients expect, even though Next.js skips dot-prefixed
  // directories during App-Router file discovery. We host the handlers
  // under `/api/*` and rewrite the well-known URL onto them. The rewrite
  // is server-side only — the client URL the MCP spec advertises stays
  // `/.well-known/oauth-protected-resource`.
  async rewrites() {
    return [
      {
        source: "/.well-known/oauth-protected-resource",
        destination: "/api/oauth-protected-resource",
      },
      {
        source: "/.well-known/oauth-protected-resource/mcp/:slug",
        destination: "/api/oauth-protected-resource/mcp/:slug",
      },
    ];
  },
};

export default withNextIntl(nextConfig);
