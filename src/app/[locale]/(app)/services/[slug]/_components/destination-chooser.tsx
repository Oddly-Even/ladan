"use client";

/**
 * The one destination chooser. Both places a service can be published — the
 * setup builder's destination step and the day-two publish dialog — render this
 * component over the same state shape, so the decision looks and behaves
 * identically whichever door the operator came through, and the fold into the
 * `ServicePublishDestination` union lives in exactly one function.
 *
 * Structure matters for assistive tech: the radio group holds radios and
 * nothing else. The selected destination's vendor fields (comboboxes, inputs)
 * render in a panel *below* the group, never inside it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Loader2, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Link } from "@/i18n/navigation";
import {
  listServiceDestinationsAction,
  listServiceUserSurfacesAction,
} from "@/app/actions/provisioning";
import { listOpenWebUiBaseModelsAction } from "@/app/actions/openwebui";
import type { ServicePublishDestination } from "@/lib/schemas/service";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** Registry-derived integration option — one entry per integration with a service adapter. */
export type DestinationIntegrationOption = {
  key: "eneo" | "openwebui";
  vendorLabel: string;
  hubHref: string;
  connections: { id: string; label: string }[];
};

export type DestinationKind = "" | "direct_mcp" | "eneo" | "openwebui";

/** Flattened destination-choice state — one bag so handlers can persist next-values. */
export type DestinationState = {
  kind: DestinationKind;
  eneoConnectionId: string;
  spaceId: string;
  spaceName: string | null;
  assistantId: string;
  assistantName: string | null;
  allowSpaceOnly: boolean;
  owuiConnectionId: string;
  owuiModelMode: "create" | "existing";
  owuiModelId: string;
  owuiModelName: string | null;
  owuiCreateName: string;
  owuiBaseModelId: string;
  acknowledged: boolean;
};

/** Slug-safe OpenWebUI preset id derived from the service slug. */
function owuiPresetId(serviceSlug: string): string {
  return `ladan-${serviceSlug}`;
}

function soleConnectionId(integration: DestinationIntegrationOption | undefined): string {
  return integration?.connections.length === 1 ? (integration.connections[0]?.id ?? "") : "";
}

/** A fresh choice: nothing selected, single connections pre-picked, model named after the service. */
export function emptyDestinationState(
  integrations: DestinationIntegrationOption[],
  serviceName: string,
): DestinationState {
  return {
    kind: "",
    eneoConnectionId: soleConnectionId(integrations.find((i) => i.key === "eneo")),
    spaceId: "",
    spaceName: null,
    assistantId: "",
    assistantName: null,
    allowSpaceOnly: false,
    owuiConnectionId: soleConnectionId(integrations.find((i) => i.key === "openwebui")),
    owuiModelMode: "create",
    owuiModelId: "",
    owuiModelName: null,
    owuiCreateName: serviceName,
    owuiBaseModelId: "",
    acknowledged: false,
  };
}

/** Rehydrate the choice from a persisted setup draft so the builder resumes where it left off. */
export function destinationStateFromDraft(
  destination: ServicePublishDestination | undefined,
  acknowledged: boolean,
  integrations: DestinationIntegrationOption[],
  serviceName: string,
): DestinationState {
  const empty = emptyDestinationState(integrations, serviceName);
  if (destination === undefined) return empty;
  if (destination.kind === "direct_mcp") return { ...empty, kind: "direct_mcp", acknowledged };

  const { target, presentation } = destination;
  if (target.type === "eneo") {
    return {
      ...empty,
      kind: "eneo",
      eneoConnectionId: target.connectionId,
      spaceId: target.space.mode === "existing" ? target.space.spaceId : "",
      spaceName: presentation.destinationLabel,
      assistantId: target.assistant?.mode === "existing" ? target.assistant.assistantId : "",
      assistantName: presentation.surfaceLabel ?? null,
      allowSpaceOnly: destination.allowTargetWithoutUserSurface === true,
      acknowledged,
    };
  }
  return {
    ...empty,
    kind: "openwebui",
    owuiConnectionId: target.connectionId,
    owuiModelMode: target.model.mode,
    owuiModelId: target.model.mode === "existing" ? target.model.modelId : "",
    owuiModelName: presentation.destinationLabel,
    owuiCreateName: target.model.mode === "create" ? target.model.name : serviceName,
    owuiBaseModelId: target.model.mode === "create" ? target.model.baseModelId : "",
    acknowledged,
  };
}

/** Fold the flattened choice state into the publish destination union (null = incomplete). */
export function buildDestination(
  s: DestinationState,
  serviceSlug: string,
): ServicePublishDestination | null {
  if (s.kind === "direct_mcp") return { kind: "direct_mcp" };
  if (s.kind === "eneo" && s.eneoConnectionId && s.spaceId) {
    return {
      kind: "integration",
      target: {
        type: "eneo",
        connectionId: s.eneoConnectionId,
        space: { mode: "existing", spaceId: s.spaceId },
        ...(s.assistantId
          ? { assistant: { mode: "existing" as const, assistantId: s.assistantId } }
          : {}),
      },
      presentation: {
        integrationLabel: "Eneo",
        destinationLabel: s.spaceName ?? s.spaceId,
        ...(s.assistantName ? { surfaceLabel: s.assistantName } : {}),
      },
      ...(s.allowSpaceOnly ? { allowTargetWithoutUserSurface: true as const } : {}),
    };
  }
  if (s.kind === "openwebui" && s.owuiConnectionId) {
    if (s.owuiModelMode === "existing" && s.owuiModelId) {
      return {
        kind: "integration",
        target: {
          type: "openwebui",
          connectionId: s.owuiConnectionId,
          model: { mode: "existing", modelId: s.owuiModelId },
        },
        presentation: {
          integrationLabel: "OpenWebUI",
          destinationLabel: s.owuiModelName ?? s.owuiModelId,
        },
      };
    }
    if (s.owuiModelMode === "create" && s.owuiCreateName.trim() && s.owuiBaseModelId) {
      return {
        kind: "integration",
        target: {
          type: "openwebui",
          connectionId: s.owuiConnectionId,
          model: {
            mode: "create",
            id: owuiPresetId(serviceSlug),
            name: s.owuiCreateName.trim(),
            baseModelId: s.owuiBaseModelId,
          },
        },
        presentation: { integrationLabel: "OpenWebUI", destinationLabel: s.owuiCreateName.trim() },
      };
    }
  }
  return null;
}

/** The eneo arm still lacks a user surface (assistant) without the explicit override. */
export function destinationNeedsSurface(destination: ServicePublishDestination): boolean {
  return (
    destination.kind === "integration" &&
    destination.target.type === "eneo" &&
    destination.target.assistant === undefined &&
    destination.allowTargetWithoutUserSurface !== true
  );
}

/** Complete, acknowledged, and reachable by a person — the single publish gate. */
export function destinationReady(destination: ServicePublishDestination | null, ack: boolean) {
  return destination !== null && ack && !destinationNeedsSurface(destination);
}

/** The i18n key namespacing the copy for a chosen kind. */
function vendorKeyFor(kind: DestinationKind): "directMcp" | "eneo" | "openwebui" | null {
  if (kind === "direct_mcp") return "directMcp";
  if (kind === "") return null;
  return kind;
}

type Option = { id: string; name: string };

export type DestinationChooserProps = {
  serviceSlug: string;
  integrations: DestinationIntegrationOption[];
  value: DestinationState;
  /**
   * Patch the choice. Any change to the destination itself invalidates the
   * acknowledgment — `keepAck` is only for the acknowledgment toggle.
   */
  onChange: (patch: Partial<DestinationState>, opts?: { keepAck?: boolean }) => void;
  /** Where an operator lands back after leaving to configure an integration. */
  returnHref: string;
};

export function DestinationChooser({
  serviceSlug,
  integrations,
  value,
  onChange,
  returnHref,
}: DestinationChooserProps) {
  const t = useTranslations("Services.builder.destination");

  // Option lists, fetched lazily per connection and reset by their parent choice.
  const [spaces, setSpaces] = useState<Option[] | null>(null);
  const [assistants, setAssistants] = useState<Option[] | null>(null);
  const [owuiModels, setOwuiModels] = useState<Option[] | null>(null);
  const [owuiBaseModels, setOwuiBaseModels] = useState<Option[] | null>(null);

  // Async fetches only mutate state in .then — safe from any call site.
  const loadList = useCallback(
    (
      setList: (items: Option[]) => void,
      load: () => Promise<{ ok: true; items: Option[] } | { ok: false; baseUrl: string }>,
    ) => {
      load()
        .then((result) => {
          if (result.ok) {
            setList(result.items);
          } else {
            setList([]);
            toast.error(t("unreachable", { baseUrl: result.baseUrl }));
          }
        })
        .catch((error: unknown) => {
          setList([]);
          toast.error(error instanceof Error ? error.message : String(error));
        });
    },
    [t],
  );

  const fetchSpaces = useCallback(
    (connectionId: string) =>
      loadList(setSpaces, () => listServiceDestinationsAction("eneo", connectionId)),
    [loadList],
  );
  const fetchAssistants = useCallback(
    (connectionId: string, spaceId: string) =>
      loadList(setAssistants, () => listServiceUserSurfacesAction("eneo", connectionId, spaceId)),
    [loadList],
  );
  const fetchOwuiModels = useCallback(
    (connectionId: string) =>
      loadList(setOwuiModels, () => listServiceDestinationsAction("openwebui", connectionId)),
    [loadList],
  );
  const fetchOwuiBaseModels = useCallback(
    (connectionId: string) =>
      loadList(setOwuiBaseModels, () => listOpenWebUiBaseModelsAction(connectionId)),
    [loadList],
  );

  // Resume: arriving with a persisted choice needs its option lists fetched
  // once. A ref guards the one-shot kick so re-renders don't re-fetch.
  const kickedRef = useRef(false);
  useEffect(() => {
    if (kickedRef.current) return;
    if (value.kind === "eneo" && value.eneoConnectionId) {
      kickedRef.current = true;
      if (spaces === null) fetchSpaces(value.eneoConnectionId);
      if (value.spaceId && assistants === null) {
        fetchAssistants(value.eneoConnectionId, value.spaceId);
      }
    }
    if (value.kind === "openwebui" && value.owuiConnectionId) {
      kickedRef.current = true;
      if (owuiModels === null) fetchOwuiModels(value.owuiConnectionId);
      if (owuiBaseModels === null) fetchOwuiBaseModels(value.owuiConnectionId);
    }
  }, [
    value,
    spaces,
    assistants,
    owuiModels,
    owuiBaseModels,
    fetchSpaces,
    fetchAssistants,
    fetchOwuiModels,
    fetchOwuiBaseModels,
  ]);

  // Event-driven selection: changing a choice resets what depends on it and
  // fetches the next level down.
  function selectKind(kind: DestinationKind) {
    onChange({ kind });
    if (kind === "eneo" && value.eneoConnectionId && spaces === null) {
      fetchSpaces(value.eneoConnectionId);
    }
    if (kind === "openwebui" && value.owuiConnectionId) {
      if (owuiModels === null) fetchOwuiModels(value.owuiConnectionId);
      if (owuiBaseModels === null) fetchOwuiBaseModels(value.owuiConnectionId);
    }
  }

  function selectEneoConnection(connectionId: string) {
    setSpaces(null);
    setAssistants(null);
    onChange({
      eneoConnectionId: connectionId,
      spaceId: "",
      spaceName: null,
      assistantId: "",
      assistantName: null,
      allowSpaceOnly: false,
    });
    if (connectionId) fetchSpaces(connectionId);
  }

  function selectSpace(spaceId: string) {
    setAssistants(null);
    onChange({
      spaceId,
      spaceName: spaces?.find((space) => space.id === spaceId)?.name ?? null,
      assistantId: "",
      assistantName: null,
      allowSpaceOnly: false,
    });
    if (value.eneoConnectionId && spaceId) fetchAssistants(value.eneoConnectionId, spaceId);
  }

  function selectOwuiConnection(connectionId: string) {
    setOwuiModels(null);
    setOwuiBaseModels(null);
    onChange({
      owuiConnectionId: connectionId,
      owuiModelId: "",
      owuiModelName: null,
      owuiBaseModelId: "",
    });
    if (connectionId) {
      fetchOwuiModels(connectionId);
      fetchOwuiBaseModels(connectionId);
    }
  }

  // Configured integrations lead: what the operator actually wired comes first,
  // and direct MCP — the option that mints a one-time key — is not the default
  // answer for someone who has a destination already.
  const configured = integrations.filter((i) => i.connections.length > 0);
  const unconfigured = integrations.filter((i) => i.connections.length === 0);
  const selectedIntegration = configured.find((i) => i.key === value.kind);
  const destination = buildDestination(value, serviceSlug);
  const vendorKey = vendorKeyFor(value.kind);

  return (
    <div className="grid gap-4">
      <RadioGroup
        aria-label={t("title")}
        value={value.kind}
        onValueChange={(next) => next && selectKind(next as DestinationKind)}
      >
        {configured.map((integration) => (
          <RadioGroupCard
            key={integration.key}
            value={integration.key}
            title={integration.vendorLabel}
            description={t(`${integration.key}.body`)}
          />
        ))}
        <RadioGroupCard
          value="direct_mcp"
          title={t("directMcp.title")}
          description={t("directMcp.body")}
        />
        {unconfigured.map((integration) => (
          <RadioGroupCard
            key={integration.key}
            value={integration.key}
            disabled
            title={integration.vendorLabel}
            description={t("notConfigured")}
          />
        ))}
      </RadioGroup>

      {unconfigured.map((integration) => (
        <Link
          key={integration.key}
          href={`${integration.hubHref}?next=${encodeURIComponent(returnHref)}`}
          className="text-brand inline-flex w-fit items-center gap-1 text-[12px] font-semibold underline-offset-4 hover:underline"
        >
          {t("configureCta", { vendor: integration.vendorLabel })}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ))}

      {selectedIntegration ? (
        <div className="border-border-subtle bg-surface-2/40 grid gap-4 rounded-lg border px-4 py-4">
          {selectedIntegration.key === "eneo" ? (
            <EneoFields
              connections={selectedIntegration.connections}
              value={value}
              spaces={spaces}
              assistants={assistants}
              onConnection={selectEneoConnection}
              onSpace={selectSpace}
              onAssistant={(assistantId) =>
                onChange({
                  assistantId,
                  assistantName:
                    assistants?.find((assistant) => assistant.id === assistantId)?.name ?? null,
                  allowSpaceOnly: false,
                })
              }
              onSpaceOnly={(allowSpaceOnly) =>
                onChange({
                  allowSpaceOnly,
                  ...(allowSpaceOnly ? { assistantId: "", assistantName: null } : {}),
                })
              }
            />
          ) : (
            <OwuiFields
              connections={selectedIntegration.connections}
              value={value}
              models={owuiModels}
              baseModels={owuiBaseModels}
              onConnection={selectOwuiConnection}
              onModelMode={(owuiModelMode) => onChange({ owuiModelMode })}
              onModel={(owuiModelId) =>
                onChange({
                  owuiModelId,
                  owuiModelName: owuiModels?.find((m) => m.id === owuiModelId)?.name ?? null,
                })
              }
              onBaseModel={(owuiBaseModelId) => onChange({ owuiBaseModelId })}
              onCreateName={(owuiCreateName) => onChange({ owuiCreateName })}
            />
          )}
        </div>
      ) : null}

      {destination !== null && vendorKey !== null ? (
        <div className="border-border-subtle grid gap-3 rounded-lg border px-4 py-4">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
            <p className="text-muted-foreground text-[12px] leading-relaxed">
              {t(`${vendorKey}.membershipNote`)}
            </p>
          </div>
          <label className="flex items-start gap-2.5 text-[12px] leading-relaxed">
            <Checkbox
              checked={value.acknowledged}
              onCheckedChange={(checked) =>
                onChange({ acknowledged: checked === true }, { keepAck: true })
              }
              className="mt-0.5"
            />
            {t(`${vendorKey}.acknowledgeLabel`)}
          </label>
        </div>
      ) : null}
    </div>
  );
}

function EneoFields({
  connections,
  value,
  spaces,
  assistants,
  onConnection,
  onSpace,
  onAssistant,
  onSpaceOnly,
}: {
  connections: { id: string; label: string }[];
  value: DestinationState;
  spaces: Option[] | null;
  assistants: Option[] | null;
  onConnection: (id: string) => void;
  onSpace: (id: string) => void;
  onAssistant: (id: string) => void;
  onSpaceOnly: (value: boolean) => void;
}) {
  const t = useTranslations("Services.builder.destination.eneo");
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor="dest-connection">{t("connectionLabel")}</Label>
        <Select value={value.eneoConnectionId} onValueChange={(v) => onConnection(v ?? "")}>
          <SelectTrigger id="dest-connection" className="w-full max-w-96">
            <SelectValue placeholder={t("connectionPlaceholder")}>
              {(v) => connections.find((c) => c.id === v)?.label ?? String(v)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {connections.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {value.eneoConnectionId ? (
        <div className="grid gap-1.5">
          <Label htmlFor="dest-space">{t("spaceLabel")}</Label>
          {spaces === null ? (
            <LoadingLine label={t("loadingSpaces")} />
          ) : (
            <Select value={value.spaceId} onValueChange={(v) => onSpace(v ?? "")}>
              <SelectTrigger id="dest-space" className="w-full max-w-96">
                <SelectValue placeholder={t("spacePlaceholder")}>
                  {(v) => spaces.find((s) => s.id === v)?.name ?? String(v)}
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
          )}
        </div>
      ) : null}

      {value.spaceId ? (
        <div className="grid gap-1.5">
          <Label htmlFor="dest-assistant">{t("assistantLabel")}</Label>
          {assistants === null ? (
            <LoadingLine label={t("loadingAssistants")} />
          ) : (
            <Select value={value.assistantId} onValueChange={(v) => onAssistant(v ?? "")}>
              <SelectTrigger id="dest-assistant" className="w-full max-w-96">
                <SelectValue placeholder={t("assistantPlaceholder")}>
                  {(v) => assistants.find((a) => a.id === v)?.name ?? String(v)}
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
          )}
          <p className="text-muted-foreground text-[11px]">{t("assistantHint")}</p>
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 w-fit rounded-sm text-[12px] underline underline-offset-4 focus-visible:ring-3 focus-visible:outline-none"
            onClick={() => onSpaceOnly(!value.allowSpaceOnly)}
          >
            {value.allowSpaceOnly ? t("spaceOnlyDisable") : t("spaceOnlyEnable")}
          </button>
          <p className="text-muted-foreground text-[11px] leading-relaxed">{t("spaceOnlyHint")}</p>
          {value.allowSpaceOnly ? (
            <p className="text-warning text-[12px] leading-relaxed">{t("spaceOnlyWarning")}</p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function OwuiFields({
  connections,
  value,
  models,
  baseModels,
  onConnection,
  onModelMode,
  onModel,
  onBaseModel,
  onCreateName,
}: {
  connections: { id: string; label: string }[];
  value: DestinationState;
  models: Option[] | null;
  baseModels: Option[] | null;
  onConnection: (id: string) => void;
  onModelMode: (mode: "create" | "existing") => void;
  onModel: (id: string) => void;
  onBaseModel: (id: string) => void;
  onCreateName: (name: string) => void;
}) {
  const t = useTranslations("Services.builder.destination.openwebui");
  // Commits on blur so typing doesn't spam persisted setup-state writes.
  const [nameDraft, setNameDraft] = useState(value.owuiCreateName);
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor="dest-owui-connection">{t("connectionLabel")}</Label>
        <Select value={value.owuiConnectionId} onValueChange={(v) => onConnection(v ?? "")}>
          <SelectTrigger id="dest-owui-connection" className="w-full max-w-96">
            <SelectValue placeholder={t("connectionPlaceholder")}>
              {(v) => connections.find((c) => c.id === v)?.label ?? String(v)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {connections.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {value.owuiConnectionId ? (
        <>
          <RadioGroup
            aria-label={t("modelModeLabel")}
            className="w-fit grid-flow-col gap-4"
            value={value.owuiModelMode}
            onValueChange={(v) => v && onModelMode(v as "create" | "existing")}
          >
            <RadioGroupCard
              value="create"
              className="border-0 p-0 text-[12px] hover:bg-transparent has-[[data-checked]]:border-0 has-[[data-checked]]:bg-transparent"
              title={t("modelModeCreate")}
            />
            <RadioGroupCard
              value="existing"
              className="border-0 p-0 text-[12px] hover:bg-transparent has-[[data-checked]]:border-0 has-[[data-checked]]:bg-transparent"
              title={t("modelModeExisting")}
            />
          </RadioGroup>

          {value.owuiModelMode === "create" ? (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="dest-owui-name">{t("modelNameLabel")}</Label>
                <Input
                  id="dest-owui-name"
                  className="w-full max-w-96"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.currentTarget.value)}
                  onBlur={() => {
                    if (nameDraft !== value.owuiCreateName) onCreateName(nameDraft);
                  }}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="dest-owui-base">{t("baseModelLabel")}</Label>
                {baseModels === null ? (
                  <LoadingLine label={t("loadingBaseModels")} />
                ) : (
                  <Select value={value.owuiBaseModelId} onValueChange={(v) => onBaseModel(v ?? "")}>
                    <SelectTrigger id="dest-owui-base" className="w-full max-w-96">
                      <SelectValue placeholder={t("baseModelPlaceholder")}>
                        {(v) => baseModels.find((m) => m.id === v)?.name ?? String(v)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {baseModels.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            </>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="dest-owui-model">{t("modelLabel")}</Label>
              {models === null ? (
                <LoadingLine label={t("loadingModels")} />
              ) : (
                <Select value={value.owuiModelId} onValueChange={(v) => onModel(v ?? "")}>
                  <SelectTrigger id="dest-owui-model" className="w-full max-w-96">
                    <SelectValue placeholder={t("modelPlaceholder")}>
                      {(v) => models.find((m) => m.id === v)?.name ?? String(v)}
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
              )}
            </div>
          )}
        </>
      ) : null}
    </>
  );
}

function LoadingLine({ label }: { label: string }) {
  return (
    <span className="text-muted-foreground inline-flex items-center gap-2 text-[12px]">
      <Loader2 className="size-3.5 animate-spin" aria-hidden />
      {label}
    </span>
  );
}
