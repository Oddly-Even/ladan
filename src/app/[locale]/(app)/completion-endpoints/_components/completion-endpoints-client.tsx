"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { ChevronDown, MessagesSquare, Pencil, Play, Trash2 } from "lucide-react";

import { randomUUID } from "@/lib/uuid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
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
import { ChatThread } from "@/app/[locale]/(app)/_components/chat-thread";
import { ChatComposer } from "@/app/[locale]/(app)/_components/chat-composer";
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
  enabled: boolean;
  /** Grant scope: collection ceiling ([] ⇒ all) + capability ceiling (null ⇒ all retrieval). */
  collectionIds: string[];
  capabilities: Capability[] | null;
  sessionTtlSeconds: number;
  rateLimitPerIp: number;
  rateLimitWindowSeconds: number;
  chatMaxPerSession: number;
  turnstileSitekey: string | null;
  turnstileSecretPreview: string | null;
  turnstileExpectedHostname: string | null;
};
export type ModelView = { id: string; name: string; modelName: string };
export type CollectionView = { id: string; slug: string; name: string };

type FormState = {
  name: string;
  slug: string;
  completionModelId: string;
  collectionIds: string[];
  capabilities: Capability[];
  enabled: boolean;
  sessionTtlSeconds: string;
  rateLimitPerIp: string;
  rateLimitWindowSeconds: string;
  chatMaxPerSession: string;
  turnstileSitekey: string;
  turnstileSecret: string;
  turnstileExpectedHostname: string;
};

const num = (s: string): number | undefined => (s.trim() === "" ? undefined : Number(s));

export function CompletionEndpointsClient({
  endpoints,
  models,
  collections,
}: {
  endpoints: EndpointView[];
  models: ModelView[];
  collections: CollectionView[];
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
      collectionIds: [...ep.collectionIds],
      capabilities: [...(ep.capabilities ?? [])],
      enabled: ep.enabled,
      sessionTtlSeconds: String(ep.sessionTtlSeconds),
      rateLimitPerIp: String(ep.rateLimitPerIp),
      rateLimitWindowSeconds: String(ep.rateLimitWindowSeconds),
      chatMaxPerSession: String(ep.chatMaxPerSession),
      turnstileSitekey: ep.turnstileSitekey ?? "",
      turnstileSecret: "",
      turnstileExpectedHostname: ep.turnstileExpectedHostname ?? "",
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
      turnstileSitekey: form.turnstileSitekey.trim() || null,
      turnstileExpectedHostname: form.turnstileExpectedHostname.trim() || null,
    };
    try {
      if (editing) {
        await updateCompletionEndpointAction(editing.slug, {
          name: form.name,
          completionModelId: form.completionModelId,
          collections: form.collectionIds,
          ...(form.capabilities.length > 0 ? { capabilities: form.capabilities } : {}),
          ...access,
          // Only send the secret when the operator typed a new one.
          ...(form.turnstileSecret.trim() ? { turnstileSecret: form.turnstileSecret.trim() } : {}),
        });
        toast.success(t("toast.updated"));
      } else {
        await createCompletionEndpointAction({
          slug: form.slug,
          name: form.name,
          completionModelId: form.completionModelId,
          ...(form.collectionIds.length > 0 ? { collections: form.collectionIds } : {}),
          ...(form.capabilities.length > 0 ? { capabilities: form.capabilities } : {}),
          ...access,
          ...(form.turnstileSecret.trim() ? { turnstileSecret: form.turnstileSecret.trim() } : {}),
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
                  <Button size="sm" variant="outline" onClick={() => setTrying(ep)}>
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
              {trying?.id === ep.id ? (
                <CardContent className="border-t py-4">
                  <EndpointTryPanel endpointId={ep.id} />
                </CardContent>
              ) : null}
            </Card>
          ))}
        </div>
      )}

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
          <Label htmlFor="ce-model">{t("form.model")}</Label>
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
              <div className="grid gap-3">
                <div className="grid gap-2">
                  <Label htmlFor="ce-ts-site">{t("form.turnstileSitekey")}</Label>
                  <Input
                    id="ce-ts-site"
                    value={form.turnstileSitekey}
                    onChange={(e) => set("turnstileSitekey", e.target.value)}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="ce-ts-secret">{t("form.turnstileSecret")}</Label>
                  <Input
                    id="ce-ts-secret"
                    type="password"
                    autoComplete="off"
                    placeholder={
                      editing?.turnstileSecretPreview ? `••••${editing.turnstileSecretPreview}` : ""
                    }
                    value={form.turnstileSecret}
                    onChange={(e) => set("turnstileSecret", e.target.value)}
                  />
                  {editing ? (
                    <p className="text-muted-foreground text-xs">{t("form.turnstileSecretKeep")}</p>
                  ) : null}
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="ce-ts-host">{t("form.turnstileHostname")}</Label>
                  <Input
                    id="ce-ts-host"
                    value={form.turnstileExpectedHostname}
                    onChange={(e) => set("turnstileExpectedHostname", e.target.value)}
                  />
                </div>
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
    collectionIds: [],
    capabilities: [],
    enabled: true,
    sessionTtlSeconds: "",
    rateLimitPerIp: "",
    rateLimitWindowSeconds: "",
    chatMaxPerSession: "",
    turnstileSitekey: "",
    turnstileSecret: "",
    turnstileExpectedHostname: "",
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

function EndpointTryPanel({ endpointId }: { endpointId: string }) {
  const t = useTranslations("CompletionEndpoints.tryPanel");
  const [sessionId] = useState(() => randomUUID());
  const [transport] = useState(
    () => new DefaultChatTransport({ api: `/api/completion-endpoints/${endpointId}/preview-chat` }),
  );
  const { messages, sendMessage, status, error } = useChat({ transport });
  const busy = status === "submitted" || status === "streaming";

  // Same thread + composer (scrolling, focus, file upload) as the MCP-server
  // "try in chat". The endpoint's model + grant scope are resolved server-side, so
  // the request body only carries the session id and any attachments.
  return (
    <div className="flex h-[26rem] min-h-0 flex-col gap-3">
      <ChatThread messages={messages} status={status} emptyText={t("empty")} />
      {error ? <p className="text-destructive text-[12px]">{t("error")}</p> : null}
      <ChatComposer
        busy={busy}
        placeholder={t("placeholder")}
        onSend={(text, attachments) => {
          void sendMessage({ text }, { body: { sessionId, attachments } });
        }}
      />
    </div>
  );
}
