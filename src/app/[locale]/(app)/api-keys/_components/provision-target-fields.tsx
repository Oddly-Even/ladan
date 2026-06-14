"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  listOpenWebUiBaseModelsAction,
  listOpenWebUiConnectionsAction,
  loadOpenWebUiContentAction,
} from "@/app/actions/openwebui";
import { listProvisionableModelsAction } from "@/app/actions/provisioning";
import { apiKeySteeringPromptAction } from "@/app/actions/api-key-playground";
import { slugify } from "@/lib/text/slug";
import { useBaseModels } from "@/app/[locale]/(app)/integrations/openwebui/_components/extras-fields";

/** The OpenWebUI provision target the parent submits (the `target` arm of the action). */
export type OwuiProvisionTarget = {
  type: "openwebui";
  connectionId: string;
  model:
    | { mode: "existing"; modelId: string }
    | { mode: "create"; id: string; name: string; baseModelId: string; systemPrompt?: string };
  bindBridge?: boolean;
};

type Conn = { id: string; label: string };
type Model = { id: string; name: string };

/**
 * The connection + model picker shared by the grant-creation wizard step and the
 * grant-detail "Provision" dialog. Self-contained: it loads the OpenWebUI
 * connections, then the chosen connection's models (existing) or base models
 * (create), and reports the assembled target (or null while incomplete) via
 * `onChange`. Pass a referentially-stable `onChange` (a useState setter is fine).
 *
 * OpenWebUI only today — the Eneo (space) arm slots in beside the connection
 * picker when that provisioner ships.
 */
export function ProvisionTargetFields({
  onChange,
  apiKeyId,
}: {
  onChange: (target: OwuiProvisionTarget | null) => void;
  /**
   * The grant being provisioned, when it already exists (grant-detail panel). Used
   * to preview the grant-tailored steering prompt that a newly-created model gets
   * by default. Absent in the create wizard (the grant isn't minted yet) — the
   * server still installs the steering prompt at provision time.
   */
  apiKeyId?: string;
}) {
  const t = useTranslations("ApiKeys.provision");

  const [conns, setConns] = useState<Conn[] | null>(null);
  const [connectionId, setConnectionId] = useState("");
  const [mode, setMode] = useState<"existing" | "create">("existing");

  const [models, setModels] = useState<Model[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelId, setModelId] = useState("");

  const [newId, setNewId] = useState("");
  const [newName, setNewName] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const [baseModelId, setBaseModelId] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [bindBridge, setBindBridge] = useState(false);
  const [defaultsLoaded, setDefaultsLoaded] = useState(false);
  // The curated tool-aware default, shown read-only by default. Writing a custom
  // prompt is the secondary path (`customPrompt`); when off, the server folds the
  // default in (we send no systemPrompt over the wire).
  const [defaultPrompt, setDefaultPrompt] = useState("");
  const [customPrompt, setCustomPrompt] = useState(false);

  // Set the name and auto-derive the model id from it (slug) until the operator
  // edits the id field by hand — then it stops tracking the name.
  function applyName(name: string) {
    setNewName(name);
    if (!idEdited) setNewId(slugify(name));
  }

  const baseModelsState = useBaseModels(
    () => listOpenWebUiBaseModelsAction(connectionId),
    t("errors.loadModelsFailed"),
  );

  // Entering create mode: load the chat base models AND seed the model NAME from
  // the deployment's curated content (only into a still-empty field). The system
  // prompt is intentionally left blank — a long prompt would balloon the dialog,
  // and the server already folds in the curated tool-aware prompt when this field
  // is empty (see `provisionGrantToModel`). The placeholder advertises that.
  async function enterCreateMode() {
    setMode("create");
    void baseModelsState.ensure();
    if (defaultsLoaded) return;
    setDefaultsLoaded(true);
    try {
      const { effective } = await loadOpenWebUiContentAction();
      if (!newName) applyName(effective.assistantName);
      // Preview the grant-tailored steering prompt (what the server installs) when
      // the grant exists; otherwise leave it to the fallback note.
      if (apiKeyId) setDefaultPrompt(await apiKeySteeringPromptAction(apiKeyId));
    } catch {
      // non-fatal: the operator fills the name manually
    }
  }

  // Switch into "write your own": seed the editor from the default so the operator
  // edits rather than starts blank.
  function customizePrompt() {
    setCustomPrompt(true);
    setSystemPrompt((v) => v || defaultPrompt);
  }

  function useDefaultPrompt() {
    setCustomPrompt(false);
    setSystemPrompt("");
  }

  // Load the configured OpenWebUI connections once, and auto-select the first so
  // the operator drops straight into picking a model (common case: one connection).
  useEffect(() => {
    let active = true;
    listOpenWebUiConnectionsAction()
      .then((rows) => {
        if (!active) return;
        const list = rows.map((r) => ({ id: r.id, label: r.label }));
        setConns(list);
        if (list[0]) selectConnection(list[0].id);
      })
      .catch(() => {
        if (active) setConns([]);
      });
    return () => {
      active = false;
    };
    // selectConnection is a stable handler over setState setters; intentionally run-once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch connection: reset dependent picks and load the connection's existing
  // model presets. An event handler (not an effect) so the resets are allowed.
  function selectConnection(id: string) {
    setConnectionId(id);
    setModelId("");
    setBaseModelId("");
    baseModelsState.reset();
    setModels([]);
    if (!id) return;
    setLoadingModels(true);
    listProvisionableModelsAction(id)
      .then(setModels)
      .catch((err) =>
        toast.error(err instanceof Error ? err.message : t("errors.loadModelsFailed")),
      )
      .finally(() => setLoadingModels(false));
  }

  // Emit the assembled target (or null while incomplete).
  useEffect(() => {
    if (!connectionId) return onChange(null);
    if (mode === "existing") {
      onChange(
        modelId
          ? { type: "openwebui", connectionId, model: { mode: "existing", modelId }, bindBridge }
          : null,
      );
      return;
    }
    const ready = newId.trim() && newName.trim() && baseModelId;
    onChange(
      ready
        ? {
            type: "openwebui",
            connectionId,
            model: {
              mode: "create",
              id: newId.trim(),
              name: newName.trim(),
              baseModelId,
              ...(systemPrompt.trim() ? { systemPrompt: systemPrompt.trim() } : {}),
            },
            bindBridge,
          }
        : null,
    );
  }, [
    connectionId,
    mode,
    modelId,
    newId,
    newName,
    baseModelId,
    systemPrompt,
    bindBridge,
    onChange,
  ]);

  if (conns === null) {
    return <p className="text-muted-foreground text-sm">{t("loading")}</p>;
  }
  if (conns.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("noConnections")}{" "}
        <Link href="/integrations/openwebui" className="text-brand underline">
          {t("noConnectionsLink")}
        </Link>
      </p>
    );
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor="provision-connection">{t("connectionLabel")}</Label>
        <Select value={connectionId} onValueChange={(v) => selectConnection(v ?? "")}>
          <SelectTrigger id="provision-connection" className="w-full min-w-0 overflow-hidden">
            <SelectValue placeholder={t("connectionPlaceholder")}>
              {(value: unknown) =>
                conns.find((c) => c.id === value)?.label ?? t("connectionPlaceholder")
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {conns.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {connectionId ? (
        <>
          <div className="grid gap-2">
            <Label>{t("modelLabel")}</Label>
            <div className="flex gap-2">
              <ModeButton active={mode === "existing"} onClick={() => setMode("existing")}>
                {t("modeExisting")}
              </ModeButton>
              <ModeButton active={mode === "create"} onClick={() => void enterCreateMode()}>
                {t("modeCreate")}
              </ModeButton>
            </div>
          </div>

          {mode === "existing" ? (
            <div className="grid gap-1.5">
              <Select
                value={modelId}
                onValueChange={(v) => setModelId(v ?? "")}
                disabled={loadingModels}
              >
                <SelectTrigger className="w-full min-w-0 overflow-hidden">
                  <SelectValue placeholder={loadingModels ? t("modelsLoading") : t("pickModel")}>
                    {(value: unknown) =>
                      models.find((m) => m.id === value)?.name ??
                      (loadingModels ? t("modelsLoading") : t("pickModel"))
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {models.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="new-model-name">{t("newModelName")}</Label>
                <Input
                  id="new-model-name"
                  value={newName}
                  onChange={(e) => applyName(e.target.value)}
                  placeholder={t("newModelNamePlaceholder")}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="new-model-id">{t("newModelId")}</Label>
                <Input
                  id="new-model-id"
                  value={newId}
                  onChange={(e) => {
                    setIdEdited(true);
                    setNewId(e.target.value);
                  }}
                  placeholder={t("newModelIdPlaceholder")}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="new-model-base">{t("baseModel")}</Label>
                <Select
                  value={baseModelId}
                  onValueChange={(v) => setBaseModelId(v ?? "")}
                  disabled={baseModelsState.loadingModels}
                >
                  <SelectTrigger id="new-model-base" className="w-full min-w-0 overflow-hidden">
                    <SelectValue
                      placeholder={
                        baseModelsState.loadingModels ? t("modelsLoading") : t("pickBaseModel")
                      }
                    >
                      {(value: unknown) =>
                        baseModelsState.baseModels.find((m) => m.id === value)?.name ??
                        (baseModelsState.loadingModels ? t("modelsLoading") : t("pickBaseModel"))
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {baseModelsState.baseModels.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="new-model-system">{t("systemPrompt")}</Label>
                  <button
                    type="button"
                    onClick={customPrompt ? useDefaultPrompt : customizePrompt}
                    className="text-brand text-xs hover:underline"
                  >
                    {customPrompt ? t("useDefaultPrompt") : t("writeOwnPrompt")}
                  </button>
                </div>
                {customPrompt ? (
                  <Textarea
                    id="new-model-system"
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    placeholder={t("systemPromptPlaceholder")}
                    rows={3}
                    // Cap growth: the Textarea uses `field-sizing-content`, so a long
                    // prompt would otherwise balloon the dialog past the viewport.
                    className="max-h-40 overflow-y-auto"
                  />
                ) : (
                  // Default-first: show the grant-tailored Ladan section read-only;
                  // adding your own instructions (a prefix) is the secondary path. The
                  // Ladan section is always added under a marked, regenerable fence.
                  <div className="border-border bg-muted/30 text-muted-foreground max-h-40 overflow-y-auto rounded-lg border p-2.5 text-[13px] whitespace-pre-wrap">
                    {defaultPrompt || t("systemPromptDefaultFallback")}
                  </div>
                )}
                <p className="text-muted-foreground text-xs">{t("systemPromptSectionNote")}</p>
              </div>
            </div>
          )}

          <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
            <Checkbox checked={bindBridge} onCheckedChange={(c) => setBindBridge(c === true)} />
            <span>
              <span className="font-medium">{t("bindBridge")}</span>
              <span className="text-muted-foreground block text-xs">{t("bindBridgeHelp")}</span>
            </span>
          </label>
        </>
      ) : null}
    </div>
  );
}

function ModeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-md border px-3 py-1.5 text-sm ${
        active ? "border-brand bg-brand/10 text-brand" : "border-border text-muted-foreground"
      }`}
    >
      {children}
    </button>
  );
}
