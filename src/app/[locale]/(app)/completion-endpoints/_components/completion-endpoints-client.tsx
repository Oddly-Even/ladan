"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { MessagesSquare, Pencil, Play, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { FormDialog, ConfirmDialog } from "@/components/ui/form-dialog";
import {
  createCompletionEndpointAction,
  deleteCompletionEndpointAction,
  updateCompletionEndpointAction,
} from "@/app/actions/completion-endpoints";

export type EndpointView = {
  id: string;
  slug: string;
  name: string;
  description: string;
  completionModelId: string;
  enabled: boolean;
  serverIds: string[];
  sessionTtlSeconds: number;
  rateLimitPerIp: number;
  rateLimitWindowSeconds: number;
  chatMaxPerSession: number;
  turnstileSitekey: string | null;
  turnstileSecretPreview: string | null;
  turnstileExpectedHostname: string | null;
};
export type ModelView = { id: string; name: string; modelName: string };
export type ServerView = { id: string; slug: string; name: string; authMode: string };

type FormState = {
  name: string;
  slug: string;
  completionModelId: string;
  serverIds: string[];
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
  servers,
}: {
  endpoints: EndpointView[];
  models: ModelView[];
  servers: ServerView[];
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
  const serverById = useMemo(() => new Map(servers.map((s) => [s.id, s])), [servers]);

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
      serverIds: [...ep.serverIds],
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
    form.completionModelId !== "" &&
    form.serverIds.length > 0;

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
          serverIds: form.serverIds,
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
          serverIds: form.serverIds,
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
          <Button onClick={openNew} disabled={models.length === 0 || servers.length === 0}>
            {t("newButton")}
          </Button>
        }
      />

      {endpoints.length === 0 ? (
        <EmptyState
          icon={<MessagesSquare className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={
            models.length === 0
              ? t("form.noModels")
              : servers.length === 0
                ? t("form.noServers")
                : t("emptyDescription")
          }
          primaryAction={
            models.length > 0 && servers.length > 0 ? (
              <Button onClick={openNew}>{t("newButton")}</Button>
            ) : undefined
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
                      {t("serversLabel")}:{" "}
                      {ep.serverIds.map((id) => serverById.get(id)?.slug ?? id).join(", ") || "—"}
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
        submitLabel={
          submitting ? t("form.saving") : editing ? t("form.save") : t("form.add")
        }
        submitting={submitting}
        submitDisabled={!canSubmit}
        contentClassName="sm:max-w-lg"
      >
        <div className="grid gap-2">
          <Label htmlFor="ce-name">{t("form.name")}</Label>
          <Input id="ce-name" value={form.name} onChange={(e) => set("name", e.target.value)} required />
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
          <select
            id="ce-model"
            className="border-input bg-background h-8 rounded-lg border px-2 text-[13px]"
            value={form.completionModelId}
            onChange={(e) => set("completionModelId", e.target.value)}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.modelName})
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label>{t("form.servers")}</Label>
          <div className="grid max-h-44 gap-1 overflow-y-auto rounded-lg border p-2">
            {servers.map((s) => {
              const checked = form.serverIds.includes(s.id);
              return (
                <label key={s.id} className="flex items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      set(
                        "serverIds",
                        e.target.checked
                          ? [...form.serverIds, s.id]
                          : form.serverIds.filter((id) => id !== s.id),
                      )
                    }
                  />
                  <span className="font-mono text-[12px]">/{s.slug}</span>
                  <span className="text-muted-foreground truncate">{s.name}</span>
                  {s.authMode !== "none" ? (
                    <Badge variant="outline" className="ml-auto text-[10px]">
                      {s.authMode} · {t("form.nonNoneWarning")}
                    </Badge>
                  ) : null}
                </label>
              );
            })}
          </div>
          <p className="text-muted-foreground text-xs">{t("form.serversHelp")}</p>
        </div>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => set("enabled", e.target.checked)}
          />
          {t("form.enabled")}
        </label>

        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer text-[13px] font-medium">{t("form.advanced")}</summary>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <NumField id="ce-ttl" label={t("form.sessionTtl")} value={form.sessionTtlSeconds} onChange={(v) => set("sessionTtlSeconds", v)} />
            <NumField id="ce-ip" label={t("form.rateLimitPerIp")} value={form.rateLimitPerIp} onChange={(v) => set("rateLimitPerIp", v)} />
            <NumField id="ce-win" label={t("form.rateWindow")} value={form.rateLimitWindowSeconds} onChange={(v) => set("rateLimitWindowSeconds", v)} />
            <NumField id="ce-max" label={t("form.chatMax")} value={form.chatMaxPerSession} onChange={(v) => set("chatMaxPerSession", v)} />
          </div>
          <div className="mt-3 grid gap-3">
            <div className="grid gap-2">
              <Label htmlFor="ce-ts-site">{t("form.turnstileSitekey")}</Label>
              <Input id="ce-ts-site" value={form.turnstileSitekey} onChange={(e) => set("turnstileSitekey", e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ce-ts-secret">{t("form.turnstileSecret")}</Label>
              <Input
                id="ce-ts-secret"
                type="password"
                autoComplete="off"
                placeholder={editing?.turnstileSecretPreview ? `••••${editing.turnstileSecretPreview}` : ""}
                value={form.turnstileSecret}
                onChange={(e) => set("turnstileSecret", e.target.value)}
              />
              {editing ? <p className="text-muted-foreground text-xs">{t("form.turnstileSecretKeep")}</p> : null}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ce-ts-host">{t("form.turnstileHostname")}</Label>
              <Input id="ce-ts-host" value={form.turnstileExpectedHostname} onChange={(e) => set("turnstileExpectedHostname", e.target.value)} />
            </div>
          </div>
        </details>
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
    serverIds: [],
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
      <Input id={id} type="number" inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function EndpointTryPanel({ endpointId }: { endpointId: string }) {
  const t = useTranslations("CompletionEndpoints.tryPanel");
  const [sessionId] = useState(() => crypto.randomUUID());
  const [input, setInput] = useState("");
  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api: `/api/completion-endpoints/${endpointId}/preview-chat`,
        prepareSendMessagesRequest: ({ messages }) => ({ body: { sessionId, messages } }),
      }),
  );
  const { messages, sendMessage, status, error } = useChat({ transport });
  const busy = status === "submitted" || status === "streaming";

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    void sendMessage({ text });
  }

  return (
    <div className="grid gap-3">
      <div className="bg-surface-1 grid max-h-72 gap-2 overflow-y-auto rounded-lg border p-3">
        {messages.length === 0 ? (
          <p className="text-muted-foreground text-center text-[12px]">{t("empty")}</p>
        ) : (
          messages.map((m) => {
            const isUser = m.role === "user";
            return (
              <div key={m.id} className={isUser ? "flex justify-end" : "flex justify-start"}>
                <div
                  className={
                    isUser
                      ? "bg-primary text-primary-foreground max-w-[85%] rounded-lg px-3 py-2 text-[13px]"
                      : "bg-surface-2 max-w-[90%] rounded-lg border px-3 py-2 text-[13px] whitespace-pre-wrap"
                  }
                >
                  {m.parts.map((part, i) => {
                    if (part.type === "text") return <span key={i}>{(part as { text: string }).text}</span>;
                    if (part.type === "dynamic-tool") {
                      const p = part as { toolName?: string; state?: string };
                      const done = p.state === "output-available" || p.state === "output-error";
                      return (
                        <span key={i} className="text-muted-foreground block font-mono text-[11px]">
                          · {p.toolName ?? "tool"}
                          {done ? " ✓" : "…"}
                        </span>
                      );
                    }
                    return null;
                  })}
                </div>
              </div>
            );
          })
        )}
      </div>
      {error ? <p className="text-destructive text-[12px]">{t("error")}</p> : null}
      <form className="flex items-end gap-2" onSubmit={submit}>
        <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder={t("placeholder")} disabled={busy} />
        <Button type="submit" disabled={busy || !input.trim()}>
          {t("send")}
        </Button>
      </form>
    </div>
  );
}
