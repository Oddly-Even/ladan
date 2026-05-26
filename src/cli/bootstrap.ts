#!/usr/bin/env bun
/**
 * Operator CLI — same service functions as the REST routes, no HTTP. Run
 * via `bun run cli <subcommand>` or, inside the dev container,
 * `docker exec ladan-dev bun run cli ...`.
 *
 * The CLI is the canonical way to seed a fresh deployment because the
 * Collection bearer token is **only ever shown at creation time** —
 * shells preserve scrollback, which makes CLI nicer than copy-pasting
 * from curl output.
 */
import { Command } from "commander";
import { createProviderCredential, listProviderCredentials } from "@/lib/providers/credentials";
import { createEmbeddingModel, listEmbeddingModels } from "@/lib/providers/embedding-models";
import { createCompletionModel, listCompletionModels } from "@/lib/providers/completion-models";
import { createCollection, listCollections } from "@/lib/providers/collections";
import {
  addToolToMcpServer,
  createMcpServer,
  listMcpServers,
  listToolsForMcpServer,
} from "@/lib/mcp/mcp-servers";
import { SEARCH_KNOWLEDGE_KIND } from "@/lib/mcp/tools/search-knowledge";
import {
  createCrawlSourceForCollection,
  listCrawlSourcesForCollection,
} from "@/lib/sources/crawl-sources";
import { enqueueRun, listRunsForSource } from "@/lib/sources/crawl-runs";
import { previewCrawlSource } from "@/lib/crawler/preview";
import { ProviderCredentialCreateSchema } from "@/lib/schemas/provider-credential";
import { EmbeddingModelCreateSchema } from "@/lib/schemas/embedding-model";
import { CompletionModelCreateSchema } from "@/lib/schemas/completion-model";
import { CollectionCreateSchema } from "@/lib/schemas/collection";
import { CrawlSourceCreateSchema } from "@/lib/schemas/crawl-source";
import { CrawlSourcePreviewInputSchema } from "@/lib/schemas/crawl-source-preview";

const program = new Command();
program.name("ladan").description("Operator CLI").version("0.0.0");

const cred = program.command("credential").description("Provider credentials");

cred
  .command("create")
  .requiredOption("--kind <kind>", "openai | anthropic | openai-compatible")
  .requiredOption("--label <label>", "Human-readable name")
  .option("--base-url <url>", "Required for openai-compatible (vLLM, Ollama, ...)")
  .requiredOption("--api-key <key>", "Cleartext API key (encrypted at rest immediately)")
  .action(async (opts) => {
    const input = ProviderCredentialCreateSchema.parse({
      kind: opts.kind,
      label: opts.label,
      baseUrl: opts.baseUrl ?? null,
      apiKey: opts.apiKey,
    });
    const row = await createProviderCredential(input);
    console.log(JSON.stringify(row, null, 2));
  });

cred.command("list").action(async () => {
  const items = await listProviderCredentials();
  console.log(JSON.stringify(items, null, 2));
});

const model = program.command("embedding-model").description("Embedding models");

model
  .command("create")
  .requiredOption("--name <name>")
  .requiredOption("--provider-credential-id <id>")
  .requiredOption("--model-name <name>", "Wire-level model id, e.g. text-embedding-3-small")
  .requiredOption("--dim <n>", "Vector dimension", (v) => Number.parseInt(v, 10))
  .action(async (opts) => {
    const input = EmbeddingModelCreateSchema.parse({
      name: opts.name,
      providerCredentialId: opts.providerCredentialId,
      modelName: opts.modelName,
      dim: opts.dim,
    });
    const row = await createEmbeddingModel(input);
    console.log(JSON.stringify(row, null, 2));
  });

model.command("list").action(async () => {
  const items = await listEmbeddingModels();
  console.log(JSON.stringify(items, null, 2));
});

const chat = program.command("completion-model").description("Chat / completion models");

chat
  .command("create")
  .requiredOption("--name <name>")
  .requiredOption("--provider-credential-id <id>")
  .requiredOption(
    "--model-name <name>",
    "Wire-level model id, e.g. gpt-4o-mini, claude-3-5-sonnet-latest",
  )
  .action(async (opts) => {
    const input = CompletionModelCreateSchema.parse({
      name: opts.name,
      providerCredentialId: opts.providerCredentialId,
      modelName: opts.modelName,
    });
    const row = await createCompletionModel(input);
    console.log(JSON.stringify(row, null, 2));
  });

chat.command("list").action(async () => {
  const items = await listCompletionModels();
  console.log(JSON.stringify(items, null, 2));
});

const coll = program.command("collection").description("Collections");

coll
  .command("create")
  .requiredOption("--slug <slug>")
  .requiredOption("--name <name>")
  .requiredOption("--embedding-model-id <id>")
  .action(async (opts) => {
    const input = CollectionCreateSchema.parse({
      slug: opts.slug,
      name: opts.name,
      embeddingModelId: opts.embeddingModelId,
    });
    const created = await createCollection(input);
    console.log(JSON.stringify(created, null, 2));
    console.error(
      "\nℹ️  Collection has no MCP bearer of its own. Create an MCP server (`bootstrap mcp-server create`) and attach a search_knowledge tool (`bootstrap mcp-server add-tool`) pointing at this Collection.\n",
    );
  });

coll.command("list").action(async () => {
  const items = await listCollections();
  console.log(JSON.stringify(items, null, 2));
});

const source = program.command("source").description("Crawl sources");

source
  .command("create")
  .requiredOption("--collection <slug>", "Collection slug to attach the source to")
  .requiredOption("--url <url>")
  .requiredOption("--crawl-type <type>", "crawl | sitemap")
  .requiredOption("--depth <n>", "Link depth (0 = seed-only)", (v) => Number.parseInt(v, 10))
  .option("--http-auth-user <user>")
  .option("--http-auth-password <pass>")
  .action(async (opts) => {
    const httpAuth = opts.httpAuthUser
      ? { user: opts.httpAuthUser, password: opts.httpAuthPassword }
      : null;
    const input = CrawlSourceCreateSchema.parse({
      url: opts.url,
      crawlType: opts.crawlType,
      depth: opts.depth,
      httpAuth,
    });
    const { source, reused } = await createCrawlSourceForCollection(opts.collection, input);
    console.log(JSON.stringify({ ...source, reused }, null, 2));
  });

source
  .command("list")
  .requiredOption("--collection <slug>")
  .action(async (opts) => {
    const items = await listCrawlSourcesForCollection(opts.collection);
    console.log(JSON.stringify(items, null, 2));
  });

source
  .command("preview")
  .description("Dry-run a candidate CrawlSource — no DB writes")
  .requiredOption("--url <url>")
  .requiredOption("--crawl-type <type>", "crawl | sitemap")
  .requiredOption("--depth <n>", "Link depth", (v) => Number.parseInt(v, 10))
  .option("--max-sample-fetches <n>", "Cap on sample-crawl fetches (1..200)", (v) =>
    Number.parseInt(v, 10),
  )
  .option("--http-auth-user <user>")
  .option("--http-auth-password <pass>")
  .action(async (opts) => {
    const httpAuth = opts.httpAuthUser
      ? { user: opts.httpAuthUser, password: opts.httpAuthPassword }
      : null;
    const input = CrawlSourcePreviewInputSchema.parse({
      url: opts.url,
      crawlType: opts.crawlType,
      depth: opts.depth,
      maxSampleFetches: opts.maxSampleFetches,
      httpAuth,
    });
    const result = await previewCrawlSource(input);
    console.log(JSON.stringify(result, null, 2));
  });

const run = program.command("run").description("Crawl runs");

run
  .command("trigger")
  .requiredOption("--source-id <id>", "CrawlSource UUID")
  .action(async (opts) => {
    const row = await enqueueRun(opts.sourceId);
    if (!row) {
      console.log("Skipped: a run is already queued or in progress");
      return;
    }
    console.log(JSON.stringify(row, null, 2));
  });

run
  .command("list")
  .requiredOption("--source-id <id>")
  .action(async (opts) => {
    const items = await listRunsForSource(opts.sourceId);
    console.log(JSON.stringify(items, null, 2));
  });

const mcp = program.command("mcp-server").description("MCP servers (exposes tools)");

mcp
  .command("create")
  .requiredOption("--slug <slug>")
  .requiredOption("--name <name>")
  .option(
    "--auth <mode>",
    "Auth mode: 'api_key' (default) accepts api_key rows minted from /api-keys; 'oauth' accepts JWTs from the deployment's configured IdP.",
    "api_key",
  )
  .option(
    "--scopes <list>",
    "(oauth only) space-delimited required scopes. Omit to inherit OAUTH_DEFAULT_SCOPES; pass an empty string for an explicit 'no scope check' override.",
  )
  .action(async (opts) => {
    if (opts.auth !== "api_key" && opts.auth !== "oauth") {
      throw new Error(`--auth must be 'api_key' or 'oauth', got '${opts.auth}'`);
    }
    let auth: { mode: "api_key" } | { mode: "oauth"; requiredScopes: string[] | null };
    if (opts.auth === "api_key") {
      auth = { mode: "api_key" };
      if (opts.scopes !== undefined) {
        throw new Error("--scopes only makes sense with --auth oauth");
      }
    } else {
      const scopes =
        opts.scopes === undefined
          ? null
          : (opts.scopes as string)
              .split(/\s+/)
              .map((s) => s.trim())
              .filter((s) => s.length > 0);
      auth = { mode: "oauth", requiredScopes: scopes };
    }
    const created = await createMcpServer({ slug: opts.slug, name: opts.name, auth });
    console.log(JSON.stringify(created, null, 2));
    if (auth.mode === "api_key") {
      console.error(
        "\n✓ api_key-mode server created — grant access from /api-keys by minting a key scoped to this server (or a global key).\n",
      );
    } else {
      console.error(
        "\n✓ oauth-mode server created — callers authenticate via JWTs from OAUTH_ISSUER.\n",
      );
    }
  });

mcp.command("list").action(async () => {
  const items = await listMcpServers();
  console.log(JSON.stringify(items, null, 2));
});

mcp
  .command("add-tool")
  .requiredOption("--mcp-server-id <id>")
  .requiredOption("--tool-kind <kind>", "Phase 1: search_knowledge")
  .requiredOption("--tool-name <name>", "Wire-format name shown to MCP clients in tools/list")
  .requiredOption("--collection-id <id>", "Collection the search_knowledge tool will read")
  .action(async (opts) => {
    if (opts.toolKind !== SEARCH_KNOWLEDGE_KIND) {
      throw new Error(
        `unknown tool kind ${opts.toolKind} (Phase 1 supports: ${SEARCH_KNOWLEDGE_KIND})`,
      );
    }
    const row = await addToolToMcpServer({
      mcpServerId: opts.mcpServerId,
      toolKind: opts.toolKind,
      toolName: opts.toolName,
      config: { collectionId: opts.collectionId },
    });
    console.log(JSON.stringify(row, null, 2));
  });

mcp
  .command("list-tools")
  .requiredOption("--mcp-server-id <id>")
  .action(async (opts) => {
    const items = await listToolsForMcpServer(opts.mcpServerId);
    console.log(JSON.stringify(items, null, 2));
  });

await program.parseAsync(process.argv);
