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

  // tsc over the whole repo is the largest serial chunk of `next build`
  // (~17 s of a ~43 s warm build). CI runs `tsc --noEmit` on every PR and
  // `bun run typecheck` covers local work, so the in-build check only
  // duplicates an existing gate.
  typescript: {
    ignoreBuildErrors: true,
  },

  experimental: {
    serverActions: {
      bodySizeLimit: "10mb",
    },
    // Turbopack only persists a compiler cache to .next/cache when opted in
    // (beta for builds). Useful locally (warm rebuilds), but the Docker image
    // build disables it via TURBOPACK_FS_CACHE=0: the release runner is
    // ephemeral so the cache is never warm there, and writing the multi-GB
    // cache dir filled the runner disk.
    turbopackFileSystemCacheForBuild: process.env.TURBOPACK_FS_CACHE !== "0",
    // Static-gen worker bound: os.cpus() sees all VM cores inside the dev
    // container, so the default of cores-1 spawns 9 Node workers — too many
    // for the container's memory budget and far more than the static page
    // count needs. Also applies in the release image build.
    cpus: 4,
  },

  // Baseline security headers for every response. The cookie-authenticated
  // operator UI is what they protect; they're harmless on the bearer-token
  // `/api` + `/mcp` surfaces (MCP App widgets are delivered as `ui://`
  // resource content over MCP, never as framable HTTP pages, so the global
  // anti-framing headers break nothing). HSTS is deliberately absent — TLS
  // terminates at the reverse proxy, which is where HSTS must be sent (see
  // docs/deploy.md). The CSP is Report-Only while the violation surface is
  // mapped; enforcement is the follow-up once the console stays quiet.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          {
            key: "Content-Security-Policy-Report-Only",
            value: [
              "default-src 'self'",
              // Next.js hydration + dev runtime need inline/eval; tightening
              // to nonces is part of the enforcement follow-up.
              "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: blob:",
              "font-src 'self' data:",
              "connect-src 'self'",
              "frame-ancestors 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].join("; "),
          },
        ],
      },
    ];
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
