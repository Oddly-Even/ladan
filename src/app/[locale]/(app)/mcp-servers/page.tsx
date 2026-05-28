import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ArrowRight, Server } from "lucide-react";
import {
  listMcpServers,
  listToolNamesForMcpServer,
  type McpServerPublic,
} from "@/lib/mcp/mcp-servers";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { listTemplatesAction } from "@/app/actions/mcp-templates";
import { loadConfig } from "@/lib/config";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Link } from "@/i18n/navigation";
import { NewMcpServerDialog } from "./new-mcp-server-dialog";
import { McpServerActions } from "./mcp-server-actions";
import { ExternallyManagedSection } from "../_components/externally-managed-section";

export const dynamic = "force-dynamic";

const SUMMARY_MAX_CHARS = 40;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("McpServers.list");
  return { title: t("metaTitle") };
}

export default async function McpServersPage() {
  const [servers, templates, collectionRows, models, completionModels, t, tCard] =
    await Promise.all([
      listMcpServers(),
      listTemplatesAction(),
      listCollections(),
      listEmbeddingModels(),
      listCompletionModels(),
      getTranslations("McpServers.list"),
      getTranslations("McpServers.card"),
    ]);
  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");

  // Resolve Collections with their embedding-model metadata so the template
  // picker's multi-select can enforce the same-model invariant client-side.
  const modelById = new Map(models.map((m) => [m.id, m]));
  const collections = collectionRows.map((c) => {
    const m = modelById.get(c.embeddingModelId);
    return {
      id: c.id,
      slug: c.slug,
      name: c.name,
      embeddingModelId: c.embeddingModelId,
      modelName: m?.modelName ?? t("unknownModel"),
      dim: m?.dim ?? 0,
    };
  });

  const completionModelOptions = completionModels.map((m) => ({
    id: m.id,
    name: m.name,
    modelName: m.modelName,
    providerCredentialId: m.providerCredentialId,
  }));

  const embeddingModelOptions = models.map((m) => ({
    id: m.id,
    name: m.name,
    modelName: m.modelName,
    dim: m.dim,
    providerCredentialId: m.providerCredentialId,
  }));

  const defaultEmbeddingModelId = models.find((m) => m.isDefault)?.id;
  const defaultCompletionModelId = completionModels.find((m) => m.isDefault)?.id;

  const toolNamesByServer: Record<string, string[]> = {};
  await Promise.all(
    servers.map(async (s) => {
      toolNamesByServer[s.id] = await listToolNamesForMcpServer(s);
    }),
  );

  const externallyManagedCount = servers.filter((s) => s.externallyManaged).length;

  return (
    <div>
      <PageHeader
        title={t("header.title")}
        subtitle={t("header.subtitle")}
        action={
          <NewMcpServerDialog
            templates={templates}
            collections={collections}
            completionModels={completionModelOptions}
            embeddingModels={embeddingModelOptions}
            defaultEmbeddingModelId={defaultEmbeddingModelId}
            defaultCompletionModelId={defaultCompletionModelId}
          />
        }
      />

      {servers.length === 0 ? (
        <EmptyState
          icon={<Server className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.description")}
          primaryAction={
            <NewMcpServerDialog
              templates={templates}
              collections={collections}
              completionModels={completionModelOptions}
              embeddingModels={embeddingModelOptions}
              defaultEmbeddingModelId={defaultEmbeddingModelId}
              defaultCompletionModelId={defaultCompletionModelId}
            />
          }
        />
      ) : (
        <>
          {servers.some((s) => !s.externallyManaged) ? (
            <div className="grid gap-3">
              {servers
                .filter((s) => !s.externallyManaged)
                .map((s) => (
                  <ServerCard
                    key={s.id}
                    server={s}
                    toolNames={toolNamesByServer[s.id] ?? []}
                    baseUrl={baseUrl}
                    t={tCard}
                  />
                ))}
            </div>
          ) : null}

          <ExternallyManagedSection
            count={externallyManagedCount}
            header={t("externallyManaged.header", { count: externallyManagedCount })}
            ariaLabel={t("externallyManaged.ariaLabel", { count: externallyManagedCount })}
          >
            {servers
              .filter((s) => s.externallyManaged)
              .map((s) => (
                <ServerCard
                  key={s.id}
                  server={s}
                  toolNames={toolNamesByServer[s.id] ?? []}
                  baseUrl={baseUrl}
                  t={tCard}
                />
              ))}
          </ExternallyManagedSection>
        </>
      )}
    </div>
  );
}

function ServerCard({
  server: s,
  toolNames,
  baseUrl,
  t,
}: {
  server: McpServerPublic;
  toolNames: string[];
  baseUrl: string;
  t: Awaited<ReturnType<typeof getTranslations<"McpServers.card">>>;
}) {
  const joined = toolNames.join(", ");
  const summary =
    joined.length <= SUMMARY_MAX_CHARS ? joined : `${joined.slice(0, SUMMARY_MAX_CHARS - 1)}…`;
  return (
    <Card className="px-5 py-4">
      <div className="grid gap-2">
        <div className="flex items-start justify-between gap-2">
          <Link href={`/mcp-servers/${s.slug}`} className="group/title min-w-0 flex-1 outline-none">
            <div className="text-foreground group-hover/title:text-foreground flex items-center gap-2 transition-colors">
              <span className="font-medium tracking-[-0.005em]">{s.name}</span>
              {s.templateId ? (
                <Badge variant="soft" className="font-mono text-[10px]">
                  {s.templateId}
                </Badge>
              ) : null}
              <ArrowRight
                aria-hidden
                className="text-muted-foreground size-4 opacity-0 transition-opacity duration-150 group-hover/title:opacity-100"
                strokeWidth={1.75}
              />
            </div>
          </Link>
          <McpServerActions
            slug={s.slug}
            name={s.name}
            toolCount={toolNames.length}
            authMode={s.authMode}
            requiredScopes={s.requiredScopes}
          />
        </div>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
          <span>{s.slug}</span>
          <span aria-hidden>·</span>
          <Badge variant="outline" className="font-mono">
            {s.authMode === "oauth" ? "oauth" : s.authMode === "none" ? "no auth" : "api-key"}
          </Badge>
          <span aria-hidden>·</span>
          <span className="truncate">
            {baseUrl}/mcp/{s.slug}
          </span>
        </div>
        <div className="text-muted-foreground flex items-center justify-between gap-2 text-[12px]">
          <span>
            {toolNames.length === 0 ? (
              <span className="italic">{t("noTools")}</span>
            ) : (
              <>
                {t("toolCount", { count: toolNames.length })}
                {summary ? (
                  <>
                    {" · "}
                    <span className="font-mono">{summary}</span>
                  </>
                ) : null}
              </>
            )}
          </span>
          <Link
            href={`/mcp-servers/${s.slug}`}
            className="text-foreground hover:text-brand inline-flex items-center gap-1 transition-colors"
          >
            {t("manage")}
            <ArrowRight className="size-3" aria-hidden />
          </Link>
        </div>
      </div>
    </Card>
  );
}
