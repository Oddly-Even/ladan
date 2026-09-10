"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { TriangleAlert } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { ProvisionLoadFailure } from "@/lib/net/integration-fetch";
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
import { listEneoConnectionsAction } from "@/app/actions/eneo";
import {
  listProvisionableGroupsAction,
  listProvisionableModelsAction,
  listServiceDestinationsAction,
  listServiceUserSurfacesAction,
} from "@/app/actions/provisioning";
import { SelectableList } from "@/components/ui/selectable-list";
import { apiKeySteeringPromptAction } from "@/app/actions/api-key-playground";
import { slugify } from "@/lib/text/slug";
import { useBaseModels } from "@/app/[locale]/(app)/integrations/openwebui/_components/extras-fields";

/** Who in OpenWebUI may use a newly created preset — maps to `access_control`. */
export type OwuiModelAccess =
  | { visibility: "public" }
  | { visibility: "groups"; groupIds: string[] };

/** The OpenWebUI provision target the parent submits (the `target` arm of the action). */
export type OwuiProvisionTarget = {
  type: "openwebui";
  connectionId: string;
  model:
    | { mode: "existing"; modelId: string }
    | {
        mode: "create";
        id: string;
        name: string;
        baseModelId: string;
        systemPrompt?: string;
        access?: OwuiModelAccess;
      };
  bindBridge?: boolean;
};

/** The Eneo provision target the parent submits (the `target` arm of the action). */
export type EneoProvisionTarget = {
  type: "eneo";
  connectionId: string;
  surface: {
    kind: "space";
    space: { mode: "existing"; spaceId: string } | { mode: "create"; name: string };
    assistant?: { mode: "existing"; assistantId: string } | { mode: "create"; name: string };
  };
};

/** Either integration's provision target. */
export type ProvisionTarget = OwuiProvisionTarget | EneoProvisionTarget;

type Conn = { id: string; label: string };
type Model = { id: string; name: string };
type Item = { id: string; name: string };

/**
 * The integration-aware provision target picker, shared by the grant-creation
 * wizard step and the grant-detail "Provision" dialog. Reports the assembled
 * target (or null while incomplete) via `onChange` — pass a referentially-stable
 * `onChange` (a useState setter is fine).
 *
 * It loads which integrations are configured (OpenWebUI + Eneo). When both exist
 * it offers a type switch; otherwise it drops straight into the one configured.
 * Each integration's fields live in a self-contained child.
 */
export function ProvisionTargetFields({
  onChange,
  apiKeyId,
}: {
  onChange: (target: ProvisionTarget | null) => void;
  apiKeyId?: string;
}) {
  const t = useTranslations("ApiKeys.provision");
  const [avail, setAvail] = useState<{ owui: boolean; eneo: boolean } | null>(null);
  const [integration, setIntegration] = useState<"openwebui" | "eneo">("openwebui");

  useEffect(() => {
    let active = true;
    Promise.all([
      listOpenWebUiConnectionsAction().catch(() => []),
      listEneoConnectionsAction().catch(() => []),
    ]).then(([owui, eneo]) => {
      if (!active) return;
      const a = { owui: owui.length > 0, eneo: eneo.length > 0 };
      setAvail(a);
      setIntegration(a.owui ? "openwebui" : "eneo");
    });
    return () => {
      active = false;
    };
  }, []);

  // Switching integration clears the in-progress target so a stale arm can't submit.
  function switchIntegration(next: "openwebui" | "eneo") {
    if (next === integration) return;
    onChange(null);
    setIntegration(next);
  }

  if (avail === null) {
    return <p className="text-muted-foreground text-sm">{t("loading")}</p>;
  }
  if (!avail.owui && !avail.eneo) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("noConnectionsAny")}{" "}
        <Link href="/integrations/openwebui" className="text-brand underline">
          {t("noConnectionsLink")}
        </Link>
      </p>
    );
  }

  return (
    <div className="grid gap-4">
      {avail.owui && avail.eneo ? (
        <div className="grid gap-2">
          <Label>{t("integrationLabel")}</Label>
          <div className="flex gap-2">
            <ModeButton
              active={integration === "openwebui"}
              onClick={() => switchIntegration("openwebui")}
            >
              {t("integrationOpenWebUi")}
            </ModeButton>
            <ModeButton active={integration === "eneo"} onClick={() => switchIntegration("eneo")}>
              {t("integrationEneo")}
            </ModeButton>
          </div>
        </div>
      ) : null}

      {integration === "openwebui" ? (
        <OwuiProvisionFields onChange={onChange} apiKeyId={apiKeyId} />
      ) : (
        <EneoProvisionFields onChange={onChange} />
      )}
    </div>
  );
}

/**
 * The OpenWebUI connection + model picker. Self-contained: it loads the OpenWebUI
 * connections, then the chosen connection's models (existing) or base models
 * (create), and reports the assembled OpenWebUI target via `onChange`.
 */
function OwuiProvisionFields({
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
  // Set when a connection-scoped load (models / groups) finds the OpenWebUI
  // unreachable — rendered as an inline alert with a retry next to the picker.
  const [loadError, setLoadError] = useState<LoadError | null>(null);

  const [newId, setNewId] = useState("");
  const [newName, setNewName] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const [baseModelId, setBaseModelId] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [bindBridge, setBindBridge] = useState(false);

  // Who may use the new preset in OpenWebUI. "public" leaves access_control open
  // (today's behavior); "groups" restricts to the chosen OpenWebUI groups. Only
  // applies to the create branch. Groups load lazily when the operator picks
  // "groups" (admin service-account view — the full instance group set).
  const [visibility, setVisibility] = useState<"public" | "groups">("public");
  const [groups, setGroups] = useState<Item[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [groupIds, setGroupIds] = useState<Set<string>>(new Set());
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

  // Load the connection's user groups once, lazily — only when the operator opts
  // into group-scoped access. Mirrors the assistant loader: best-effort, toasts on
  // failure, and the picker shows an empty-state when none are defined.
  async function loadGroups(id: string) {
    if (!id) return;
    setLoadingGroups(true);
    setLoadError(null);
    try {
      const res = await listProvisionableGroupsAction(id);
      if (res.ok) {
        setGroups(res.items);
        setGroupsLoaded(true);
      } else {
        setLoadError({ failure: res, retry: () => void loadGroups(id) });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.loadGroupsFailed"));
    } finally {
      setLoadingGroups(false);
    }
  }

  function pickVisibility(next: "public" | "groups") {
    setVisibility(next);
    if (next === "groups" && !groupsLoaded && connectionId) void loadGroups(connectionId);
  }

  function toggleGroup(id: string) {
    setGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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
    // Groups belong to the connection — reset the picker so a stale group from
    // another OpenWebUI can't be submitted.
    setGroups([]);
    setGroupsLoaded(false);
    setGroupIds(new Set());
    setLoadError(null);
    if (!id) return;
    loadModels(id);
  }

  // Load the connection's existing model presets, routing an unreachable-target
  // failure to the inline alert (with a retry) instead of a transient toast.
  function loadModels(id: string) {
    setLoadingModels(true);
    setLoadError(null);
    listProvisionableModelsAction(id)
      .then((res) => {
        if (res.ok) setModels(res.items);
        else setLoadError({ failure: res, retry: () => loadModels(id) });
      })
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
    // Group-scoped access needs at least one group picked; until then the create
    // target is incomplete (mirrors the "pick a model" gate). Public always emits.
    const access: OwuiModelAccess | undefined =
      visibility === "groups" ? { visibility: "groups", groupIds: [...groupIds] } : undefined;
    const accessReady = visibility !== "groups" || groupIds.size > 0;
    const ready = newId.trim() && newName.trim() && baseModelId && accessReady;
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
              ...(access ? { access } : {}),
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
    visibility,
    groupIds,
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

  // A connection-level failure (models / groups) wins; otherwise surface a
  // failed base-model load (create mode) under the same alert.
  const activeError: LoadError | null =
    loadError ??
    (baseModelsState.loadError
      ? { failure: baseModelsState.loadError, retry: () => void baseModelsState.ensure() }
      : null);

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

      {activeError ? (
        <UnreachableAlert
          failure={activeError.failure}
          integration="openwebui"
          onRetry={activeError.retry}
        />
      ) : null}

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

              <div className="grid gap-1.5">
                <Label htmlFor="new-model-access">{t("accessLabel")}</Label>
                <Select
                  value={visibility}
                  onValueChange={(v) => pickVisibility((v as "public" | "groups") ?? "public")}
                >
                  <SelectTrigger id="new-model-access" className="w-full min-w-0 overflow-hidden">
                    <SelectValue>{(v: unknown) => t(`accessOption.${v as string}`)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="public">{t("accessOption.public")}</SelectItem>
                    <SelectItem value="groups">{t("accessOption.groups")}</SelectItem>
                  </SelectContent>
                </Select>
                {visibility === "groups" ? (
                  <SelectableList
                    items={groups.map((g) => ({ id: g.id, label: g.name }))}
                    selected={groupIds}
                    onToggle={toggleGroup}
                    searchPlaceholder={t("groupsSearchPlaceholder")}
                    emptyText={loadingGroups ? t("groupsLoading") : t("noGroups")}
                    countLabel={(n) => t("groupsSelected", { count: n })}
                    monoSublabel={false}
                  />
                ) : (
                  <p className="text-muted-foreground text-xs">{t("accessPublicNote")}</p>
                )}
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

/**
 * The Eneo connection → space → assistant picker. Self-contained: it loads the
 * Eneo connections, then the chosen connection's spaces (existing) and the chosen
 * space's assistants (existing), and reports the assembled Eneo target via
 * `onChange`. Create modes (new space / new assistant) need a user-owned Eneo key
 * on the connection — surfaced as a note.
 */
function EneoProvisionFields({
  onChange,
}: {
  onChange: (target: EneoProvisionTarget | null) => void;
}) {
  const t = useTranslations("ApiKeys.provision");

  const [conns, setConns] = useState<Conn[] | null>(null);
  const [connectionId, setConnectionId] = useState("");

  const [spaceMode, setSpaceMode] = useState<"existing" | "create">("existing");
  const [spaces, setSpaces] = useState<Item[]>([]);
  const [loadingSpaces, setLoadingSpaces] = useState(false);
  const [spaceId, setSpaceId] = useState("");
  const [newSpaceName, setNewSpaceName] = useState("");

  const [assistantMode, setAssistantMode] = useState<"none" | "existing" | "create">("none");
  const [assistants, setAssistants] = useState<Item[]>([]);
  const [loadingAssistants, setLoadingAssistants] = useState(false);
  const [assistantId, setAssistantId] = useState("");
  const [newAssistantName, setNewAssistantName] = useState("");
  // Set when a connection-scoped load (spaces / assistants) finds Eneo unreachable.
  const [loadError, setLoadError] = useState<LoadError | null>(null);

  // Existing-assistant only makes sense for an existing space (a created space has
  // no assistants yet). Fall back to "none" if the space mode flips to create.
  const canPickAssistant = spaceMode === "existing" && Boolean(spaceId);

  // Load the configured Eneo connections once, auto-selecting the first.
  useEffect(() => {
    let active = true;
    listEneoConnectionsAction()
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
    // selectConnection is a stable handler over setState setters; run-once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function selectConnection(id: string) {
    setConnectionId(id);
    setSpaceId("");
    setSpaces([]);
    setAssistants([]);
    setAssistantMode("none");
    setAssistantId("");
    setLoadError(null);
    if (!id) return;
    loadSpaces(id);
  }

  function loadSpaces(id: string) {
    setLoadingSpaces(true);
    setLoadError(null);
    listServiceDestinationsAction("eneo", id)
      .then((res) => {
        if (res.ok) setSpaces(res.items);
        else setLoadError({ failure: res, retry: () => loadSpaces(id) });
      })
      .catch((err) =>
        toast.error(err instanceof Error ? err.message : t("errors.loadSpacesFailed")),
      )
      .finally(() => setLoadingSpaces(false));
  }

  function selectSpace(id: string) {
    setSpaceId(id);
    setAssistants([]);
    setAssistantId("");
    if (id && assistantMode === "existing") void loadAssistants(id);
  }

  async function loadAssistants(sid: string) {
    setLoadingAssistants(true);
    setLoadError(null);
    try {
      const res = await listServiceUserSurfacesAction("eneo", connectionId, sid);
      if (res.ok) setAssistants(res.items);
      else setLoadError({ failure: res, retry: () => void loadAssistants(sid) });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.loadAssistantsFailed"));
    } finally {
      setLoadingAssistants(false);
    }
  }

  function pickAssistantMode(next: "none" | "existing" | "create") {
    setAssistantMode(next);
    setAssistantId("");
    if (next === "existing" && spaceId) void loadAssistants(spaceId);
  }

  // Emit the assembled target (or null while incomplete).
  useEffect(() => {
    if (!connectionId) return onChange(null);
    const space =
      spaceMode === "existing"
        ? spaceId
          ? ({ mode: "existing", spaceId } as const)
          : null
        : newSpaceName.trim()
          ? ({ mode: "create", name: newSpaceName.trim() } as const)
          : null;
    if (!space) return onChange(null);

    let assistant: EneoProvisionTarget["surface"]["assistant"];
    if (assistantMode === "existing") {
      if (!canPickAssistant || !assistantId) return onChange(null);
      assistant = { mode: "existing", assistantId };
    } else if (assistantMode === "create") {
      if (!newAssistantName.trim()) return onChange(null);
      assistant = { mode: "create", name: newAssistantName.trim() };
    }
    onChange({
      type: "eneo",
      connectionId,
      surface: { kind: "space", space, ...(assistant ? { assistant } : {}) },
    });
  }, [
    connectionId,
    spaceMode,
    spaceId,
    newSpaceName,
    assistantMode,
    assistantId,
    newAssistantName,
    canPickAssistant,
    onChange,
  ]);

  if (conns === null) {
    return <p className="text-muted-foreground text-sm">{t("loading")}</p>;
  }
  if (conns.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("noEneoConnections")}{" "}
        <Link href="/integrations/eneo" className="text-brand underline">
          {t("noEneoConnectionsLink")}
        </Link>
      </p>
    );
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor="eneo-connection">{t("connectionLabel")}</Label>
        <Select value={connectionId} onValueChange={(v) => selectConnection(v ?? "")}>
          <SelectTrigger id="eneo-connection" className="w-full min-w-0 overflow-hidden">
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

      {loadError ? (
        <UnreachableAlert
          failure={loadError.failure}
          integration="eneo"
          onRetry={loadError.retry}
        />
      ) : null}

      {connectionId ? (
        <>
          <div className="grid gap-2">
            <Label>{t("spaceLabel")}</Label>
            <div className="flex gap-2">
              <ModeButton
                active={spaceMode === "existing"}
                onClick={() => setSpaceMode("existing")}
              >
                {t("spaceExisting")}
              </ModeButton>
              <ModeButton
                active={spaceMode === "create"}
                onClick={() => {
                  setSpaceMode("create");
                  if (assistantMode === "existing") pickAssistantMode("none");
                }}
              >
                {t("spaceCreate")}
              </ModeButton>
            </div>
          </div>

          {spaceMode === "existing" ? (
            <Select
              value={spaceId}
              onValueChange={(v) => selectSpace(v ?? "")}
              disabled={loadingSpaces}
            >
              <SelectTrigger className="w-full min-w-0 overflow-hidden">
                <SelectValue placeholder={loadingSpaces ? t("spacesLoading") : t("pickSpace")}>
                  {(value: unknown) =>
                    spaces.find((s) => s.id === value)?.name ??
                    (loadingSpaces ? t("spacesLoading") : t("pickSpace"))
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {spaces.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="new-space-name">{t("newSpaceName")}</Label>
              <Input
                id="new-space-name"
                value={newSpaceName}
                onChange={(e) => setNewSpaceName(e.target.value)}
                placeholder={t("newSpaceNamePlaceholder")}
              />
            </div>
          )}

          <div className="grid gap-2">
            <Label>{t("assistantLabel")}</Label>
            <div className="flex gap-2">
              <ModeButton
                active={assistantMode === "none"}
                onClick={() => pickAssistantMode("none")}
              >
                {t("assistantNone")}
              </ModeButton>
              <ModeButton
                active={assistantMode === "existing"}
                disabled={!canPickAssistant}
                onClick={() => pickAssistantMode("existing")}
              >
                {t("assistantExisting")}
              </ModeButton>
              <ModeButton
                active={assistantMode === "create"}
                onClick={() => pickAssistantMode("create")}
              >
                {t("assistantCreate")}
              </ModeButton>
            </div>
          </div>

          {assistantMode === "existing" ? (
            <Select
              value={assistantId}
              onValueChange={(v) => setAssistantId(v ?? "")}
              disabled={loadingAssistants}
            >
              <SelectTrigger className="w-full min-w-0 overflow-hidden">
                <SelectValue
                  placeholder={loadingAssistants ? t("assistantsLoading") : t("pickAssistant")}
                >
                  {(value: unknown) =>
                    assistants.find((a) => a.id === value)?.name ??
                    (loadingAssistants ? t("assistantsLoading") : t("pickAssistant"))
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {assistants.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          {assistantMode === "create" ? (
            <div className="grid gap-1.5">
              <Label htmlFor="new-assistant-name">{t("newAssistantName")}</Label>
              <Input
                id="new-assistant-name"
                value={newAssistantName}
                onChange={(e) => setNewAssistantName(e.target.value)}
                placeholder={t("newAssistantNamePlaceholder")}
              />
            </div>
          ) : null}

          {spaceMode === "create" || assistantMode === "create" ? (
            <p className="text-muted-foreground text-xs">{t("createNeedsUserKey")}</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** A failed connection-scoped load plus how to retry it. */
type LoadError = { failure: ProvisionLoadFailure; retry: () => void };

/**
 * Inline destructive alert shown next to the connection picker when a target
 * load fails: it names the integration + URL and the reason, offers a retry, and
 * links to the connection settings. The two failure kinds get different copy
 * because they have different fixes — an unreachable target is an address, an
 * unauthorized one is a stored key.
 */
function UnreachableAlert({
  failure,
  integration,
  onRetry,
}: {
  failure: ProvisionLoadFailure;
  integration: "openwebui" | "eneo";
  onRetry: () => void;
}) {
  const t = useTranslations("ApiKeys.provision");
  const tHealth = useTranslations("Integrations.health");
  const integrationName =
    integration === "openwebui" ? t("integrationOpenWebUi") : t("integrationEneo");
  const settingsHref =
    integration === "openwebui" ? "/integrations/openwebui" : "/integrations/eneo";
  return (
    <Alert variant="destructive">
      <TriangleAlert />
      <AlertTitle>
        {failure.kind === "unauthorized"
          ? tHealth("unauthorized.title", { vendor: integrationName })
          : t("errors.unreachable.title")}
      </AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>
          {failure.kind === "unauthorized"
            ? tHealth("unauthorized.fix", { vendor: integrationName })
            : t(`errors.unreachable.${failure.reason}`, {
                integration: integrationName,
                url: failure.baseUrl,
              })}
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onRetry}
            className="text-destructive font-medium underline underline-offset-3"
          >
            {t("errors.unreachable.retry")}
          </button>
          <Link href={settingsHref} className="font-medium underline underline-offset-3">
            {t("errors.unreachable.checkConnection")}
          </Link>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function ModeButton({
  active,
  onClick,
  children,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`rounded-md border px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-50 ${
        active ? "border-brand bg-brand/10 text-brand" : "border-border text-muted-foreground"
      }`}
    >
      {children}
    </button>
  );
}
