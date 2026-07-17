"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { MessagesSquare, Pencil, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { deleteCompletionEndpointAction } from "@/app/actions/completion-endpoints";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceChip } from "../../_components/service-refs";
import { EndpointWizard } from "./endpoint-wizard";

export type EndpointView = {
  id: string;
  slug: string;
  name: string;
  description: string;
  completionModelId: string;
  /** Tool synthesis model. null ⇒ same as the chat model. */
  toolCompletionModelId: string | null;
  /** Audio-tool transcription model. null ⇒ deployment default. */
  transcriptionModelId: string | null;
  enabled: boolean;
  /** Grant scope: collection ceiling ([] ⇒ all) + capability ceiling (null ⇒ all retrieval). */
  collectionIds: string[];
  capabilities: Capability[] | null;
  sessionTtlSeconds: number;
  rateLimitPerIp: number;
  rateLimitWindowSeconds: number;
  chatMaxPerSession: number;
  turnstileEnabled: boolean;
  /** The chat-surface grant the endpoint owns. */
  grantId: string;
  /** Owning service when the endpoint is a service channel. */
  service: ServiceRef | null;
};
export type ModelView = { id: string; name: string; modelName: string };
export type CollectionView = { id: string; slug: string; name: string };

export function CompletionEndpointsClient({
  endpoints,
  models,
  transcriptionModels,
  collections,
  turnstileAvailable,
}: {
  endpoints: EndpointView[];
  models: ModelView[];
  transcriptionModels: ModelView[];
  collections: CollectionView[];
  /** Whether the deployment carries TURNSTILE_* env — gates the opt-in switch. */
  turnstileAvailable: boolean;
}) {
  const t = useTranslations("CompletionEndpoints");
  const router = useRouter();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<EndpointView | null>(null);
  const [deleting, setDeleting] = useState<EndpointView | null>(null);
  const [pending, setPending] = useState(false);

  const modelById = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const collectionById = useMemo(() => new Map(collections.map((c) => [c.id, c])), [collections]);

  function openNew() {
    setEditing(null);
    setDialogOpen(true);
  }

  function openEdit(ep: EndpointView) {
    setEditing(ep);
    setDialogOpen(true);
  }

  async function onDelete() {
    if (!deleting) return;
    setPending(true);
    try {
      await deleteCompletionEndpointAction(deleting.slug);
      toast.success(t("toast.deleted"));
      setDeleting(null);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toast.failed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <Button onClick={openNew} disabled={models.length === 0}>
            {t("newButton")}
          </Button>
        }
      />

      {endpoints.length === 0 ? (
        <EmptyState
          icon={<MessagesSquare className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={models.length === 0 ? t("form.noModels") : t("emptyDescription")}
          primaryAction={
            models.length > 0 ? <Button onClick={openNew}>{t("newButton")}</Button> : undefined
          }
        />
      ) : (
        <div className="grid gap-4">
          {endpoints.map((ep) => (
            <Card key={ep.id} className="gap-0 py-0">
              <CardHeader className="flex flex-row items-center justify-between gap-3 py-4">
                <div className="grid min-w-0 gap-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-medium tracking-[-0.005em]">{ep.name}</span>
                    <Badge variant="soft" className="font-mono text-[10px]">
                      /{ep.slug}
                    </Badge>
                    <Badge variant={ep.enabled ? "soft" : "outline"} className="text-[10px]">
                      {ep.enabled ? t("enabled") : t("disabled")}
                    </Badge>
                    {ep.service ? <ServiceChip service={ep.service} anchor="channels" /> : null}
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px]">
                    <span>
                      {t("modelLabel")}: {modelById.get(ep.completionModelId)?.name ?? "—"}
                    </span>
                    <span aria-hidden>·</span>
                    <span>
                      {t("knowledgeLabel")}:{" "}
                      {ep.collectionIds.length === 0
                        ? t("allCollections")
                        : ep.collectionIds
                            .map((id) => collectionById.get(id)?.name ?? id)
                            .join(", ")}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => openEdit(ep)}>
                    <Pencil className="size-3.5" /> {t("edit")}
                  </Button>
                  {/* A service channel is deleted by unpublishing it from the
                      service (endpoint + grant go together) — no raw delete. */}
                  {ep.service ? null : (
                    <Button
                      size="icon-sm"
                      variant="outline"
                      aria-label={t("delete")}
                      onClick={() => setDeleting(ep)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </CardHeader>
            </Card>
          ))}
        </div>
      )}

      <EndpointWizard
        editing={editing}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onSaved={() => router.refresh()}
        models={models}
        transcriptionModels={transcriptionModels}
        collections={collections}
        turnstileAvailable={turnstileAvailable}
      />

      <ConfirmDialog
        open={deleting != null}
        onOpenChange={(o) => (o ? null : setDeleting(null))}
        title={t("deleteConfirm.title")}
        description={t("deleteConfirm.description")}
        confirmLabel={t("deleteConfirm.confirm")}
        onConfirm={onDelete}
        pending={pending}
        destructive
      />
    </div>
  );
}
