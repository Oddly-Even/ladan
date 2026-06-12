"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronDown, MessagesSquare, Pencil, Play, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { FormDialog, ConfirmDialog } from "@/components/ui/form-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SelectableList } from "@/components/ui/selectable-list";
import { ModelSelect } from "@/app/[locale]/(app)/mcp-servers/_components/model-select";
import { PlaygroundSessionProvider } from "@/app/[locale]/(app)/_components/playground-session-context";
import { PlaygroundChatLauncher } from "@/app/[locale]/(app)/_components/playground-chat-launcher";
import {
  createCompletionEndpointAction,
  deleteCompletionEndpointAction,
  updateCompletionEndpointAction,
} from "@/app/actions/completion-endpoints";
import {
  CAPABILITIES,
  isExplicitOnlyCapability,
  type Capability,
} from "@/lib/mcp/tools/capabilities";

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
};
export type ModelView = { id: string; name: string; modelName: string };
export type CollectionView = { id: string; slug: string; name: string };

type FormState = {
  name: string;
  slug: string;
  completionModelId: string;
  /** "" ⇒ same as the chat model. */
  toolCompletionModelId: string;
  /** "" ⇒ deployment default. */
  transcriptionModelId: string;
  collectionIds: string[];
  capabilities: Capability[];
  enabled: boolean;
  sessionTtlSeconds: string;
  rateLimitPerIp: string;
  rateLimitWindowSeconds: string;
  chatMaxPerSession: string;
  turnstileEnabled: boolean;
};

const num = (s: string): number | undefined => (s.trim() === "" ? undefined : Number(s));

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
  const [trying, setTrying] = useState<EndpointView | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [pending, setPending] = useState(false);

  const modelById = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const collectionById = useMemo(() => new Map(collections.map((c) => [c.id, c])), [collections]);

  const [form, setForm] = useState<FormState>(emptyForm(models[0]?.id ?? ""));
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  function openNew() {
    setEditing(null);
    setForm(emptyForm(models[0]?.id ?? ""));
    setDialogOpen(true);
  }

  function openEdit(ep: EndpointView) {
    setEditing(ep);
    setForm({
      name: ep.name,
      slug: ep.slug,
      completionModelId: ep.completionModelId,
      toolCompletionModelId: ep.toolCompletionModelId ?? "",
      transcriptionModelId: ep.transcriptionModelId ?? "",
      collectionIds: [...ep.collectionIds],
      capabilities: [...(ep.capabilities ?? [])],
      enabled: ep.enabled,
      sessionTtlSeconds: String(ep.sessionTtlSeconds),
      rateLimitPerIp: String(ep.rateLimitPerIp),
      rateLimitWindowSeconds: String(ep.rateLimitWindowSeconds),
      chatMaxPerSession: String(ep.chatMaxPerSession),
      turnstileEnabled: ep.turnstileEnabled,
    });
    setDialogOpen(true);
  }

  const canSubmit =
    form.name.trim() !== "" &&
    (editing != null || form.slug.trim() !== "") &&
    form.completionModelId !== "";

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    const access = {
      enabled: form.enabled,
      sessionTtlSeconds: num(form.sessionTtlSeconds),
      rateLimitPerIp: num(form.rateLimitPerIp),
      rateLimitWindowSeconds: num(form.rateLimitWindowSeconds),
      chatMaxPerSession: num(form.chatMaxPerSession),
      turnstileEnabled: form.turnstileEnabled,
    };
    try {
      if (editing) {
        await updateCompletionEndpointAction(editing.slug, {
          name: form.name,
          completionModelId: form.completionModelId,
          // Full replace: "" ⇒ null clears (same-as-chat / deployment default).
          toolCompletionModelId: form.toolCompletionModelId || null,
          transcriptionModelId: form.transcriptionModelId || null,
          collections: form.collectionIds,
          ...(form.capabilities.length > 0 ? { capabilities: form.capabilities } : {}),
          ...access,
        });
        toast.success(t("toast.updated"));
      } else {
        await createCompletionEndpointAction({
          slug: form.slug,
          name: form.name,
          completionModelId: form.completionModelId,
          ...(form.toolCompletionModelId
            ? { toolCompletionModelId: form.toolCompletionModelId }
            : {}),
          ...(form.transcriptionModelId ? { transcriptionModelId: form.transcriptionModelId } : {}),
          ...(form.collectionIds.length > 0 ? { collections: form.collectionIds } : {}),
          ...(form.capabilities.length > 0 ? { capabilities: form.capabilities } : {}),
          ...access,
        });
        toast.success(t("toast.created"));
      }
      setDialogOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toast.failed"));
    } finally {
      setSubmitting(false);
    }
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
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setTrying((cur) => (cur?.id === ep.id ? null : ep))}
                  >
                    <Play className="size-3.5" /> {t("try")}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => openEdit(ep)}>
                    <Pencil className="size-3.5" /> {t("edit")}
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="outline"
                    aria-label={t("delete")}
                    onClick={() => setDeleting(ep)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </CardHeader>
            </Card>
          ))}
        </div>
      )}

      {/* Shared "try in chat" experience (same launcher + panel as the MCP
          endpoint pages), opened immediately by the Try button and re-keyed
          per endpoint so switching targets starts a fresh session. */}
      {trying ? (
        <PlaygroundSessionProvider key={trying.id}>
          <PlaygroundChatLauncher
            backend={{ kind: "completion-endpoint", endpointId: trying.id }}
            defaultOpen
          />
        </PlaygroundSessionProvider>
      ) : null}

      <FormDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={editing ? t("form.editTitle") : t("form.newTitle")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("form.saving") : editing ? t("form.save") : t("form.add")}
        submitting={submitting}
        submitDisabled={!canSubmit}
        contentClassName="sm:max-w-lg"
      >
        <div className="grid gap-2">
          <Label htmlFor="ce-name">{t("form.name")}</Label>
          <Input
            id="ce-name"
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
            required
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="ce-slug">{t("form.slug")}</Label>
          <Input
            id="ce-slug"
            value={form.slug}
            onChange={(e) => set("slug", e.target.value)}
            disabled={editing != null}
            required={editing == null}
          />
          <p className="text-muted-foreground text-xs">{t("form.slugHelp")}</p>
        </div>
        <div className="grid gap-2">
          <Label>{t("form.modelsHeading")}</Label>
          <p className="text-muted-foreground text-xs">{t("form.modelsHint")}</p>
          <div className="grid gap-1.5">
            <Label htmlFor="ce-model" className="text-muted-foreground text-xs">
              {t("form.model")}
            </Label>
            <Select
              value={form.completionModelId}
              onValueChange={(v) => v && set("completionModelId", v as string)}
            >
              <SelectTrigger id="ce-model" className="w-full">
                <SelectValue>
                  {(v: unknown) => {
                    const m = modelById.get(v as string);
                    return m ? `${m.name} (${m.modelName})` : "";
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name} ({m.modelName})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ce-tool-model" className="text-muted-foreground text-xs">
              {t("form.toolModel")}
            </Label>
            <ModelSelect
              id="ce-tool-model"
              value={form.toolCompletionModelId}
              options={models.map((m) => ({ id: m.id, label: `${m.name} (${m.modelName})` }))}
              placeholder={t("form.toolModelSameAsChat")}
              clearLabel={t("form.toolModelSameAsChat")}
              onChange={(id) => set("toolCompletionModelId", id)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ce-transcription-model" className="text-muted-foreground text-xs">
              {t("form.transcriptionModel")}
            </Label>
            <ModelSelect
              id="ce-transcription-model"
              value={form.transcriptionModelId}
              options={transcriptionModels.map((m) => ({
                id: m.id,
                label: `${m.name} (${m.modelName})`,
              }))}
              placeholder={t("form.transcriptionModelDefault")}
              clearLabel={t("form.transcriptionModelDefault")}
              onChange={(id) => set("transcriptionModelId", id)}
            />
          </div>
        </div>
        <div className="grid gap-2">
          <Label>{t("form.collections")}</Label>
          <SelectableList
            items={collections.map((c) => ({ id: c.id, label: c.name, sublabel: c.slug }))}
            selected={new Set(form.collectionIds)}
            onToggle={(id) =>
              set(
                "collectionIds",
                form.collectionIds.includes(id)
                  ? form.collectionIds.filter((x) => x !== id)
                  : [...form.collectionIds, id],
              )
            }
            searchPlaceholder={t("form.searchCollections")}
            emptyText={t("form.noCollections")}
            countLabel={(n) => t("form.collectionsSelected", { count: n })}
          />
          <p className="text-muted-foreground text-xs">{t("form.collectionsHelp")}</p>
        </div>
        <div className="grid gap-2">
          <Label>{t("form.capabilities")}</Label>
          <SelectableList
            items={CAPABILITIES.filter((c) => !isExplicitOnlyCapability(c)).map((c) => ({
              id: c,
              label: t(`form.capability.${c}`),
            }))}
            selected={new Set(form.capabilities)}
            onToggle={(id) =>
              set(
                "capabilities",
                form.capabilities.includes(id as Capability)
                  ? form.capabilities.filter((x) => x !== id)
                  : [...form.capabilities, id as Capability],
              )
            }
            searchPlaceholder=""
            emptyText=""
            monoSublabel={false}
            searchThreshold={Number.POSITIVE_INFINITY}
          />
          <p className="text-muted-foreground text-xs">{t("form.capabilitiesHelp")}</p>
        </div>
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="ce-enabled">{t("form.enabled")}</Label>
          <Switch
            id="ce-enabled"
            checked={form.enabled}
            onCheckedChange={(checked) => set("enabled", checked)}
          />
        </div>

        <Collapsible className="rounded-lg border">
          <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] font-medium">
            <ChevronDown className="text-muted-foreground size-4 shrink-0 transition-transform group-aria-expanded:rotate-180" />
            {t("form.advanced")}
          </CollapsibleTrigger>
          <CollapsibleContent className="border-t">
            <div className="grid gap-3 p-3">
              <div className="grid grid-cols-2 gap-3">
                <NumField
                  id="ce-ttl"
                  label={t("form.sessionTtl")}
                  value={form.sessionTtlSeconds}
                  onChange={(v) => set("sessionTtlSeconds", v)}
                />
                <NumField
                  id="ce-ip"
                  label={t("form.rateLimitPerIp")}
                  value={form.rateLimitPerIp}
                  onChange={(v) => set("rateLimitPerIp", v)}
                />
                <NumField
                  id="ce-win"
                  label={t("form.rateWindow")}
                  value={form.rateLimitWindowSeconds}
                  onChange={(v) => set("rateLimitWindowSeconds", v)}
                />
                <NumField
                  id="ce-max"
                  label={t("form.chatMax")}
                  value={form.chatMaxPerSession}
                  onChange={(v) => set("chatMaxPerSession", v)}
                />
              </div>
              <div className="grid gap-2">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="ce-turnstile">{t("form.turnstileEnabled")}</Label>
                  <Switch
                    id="ce-turnstile"
                    checked={form.turnstileEnabled}
                    onCheckedChange={(checked) => set("turnstileEnabled", checked)}
                    disabled={!turnstileAvailable}
                  />
                </div>
                <p className="text-muted-foreground text-xs">
                  {turnstileAvailable ? t("form.turnstileHelp") : t("form.turnstileUnavailable")}
                </p>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </FormDialog>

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

function emptyForm(modelId: string): FormState {
  return {
    name: "",
    slug: "",
    completionModelId: modelId,
    toolCompletionModelId: "",
    transcriptionModelId: "",
    collectionIds: [],
    capabilities: [],
    enabled: true,
    sessionTtlSeconds: "",
    rateLimitPerIp: "",
    rateLimitWindowSeconds: "",
    chatMaxPerSession: "",
    turnstileEnabled: false,
  };
}

function NumField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-[12px]">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
