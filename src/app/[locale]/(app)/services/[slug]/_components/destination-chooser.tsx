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
import {
  ArrowRight,
  Check,
  Circle,
  CircleCheck,
  CircleSlash,
  ExternalLink,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import {
  listServiceDestinationsAction,
  listServiceUserSurfacesAction,
} from "@/app/actions/provisioning";
import { listOpenWebUiBaseModelsAction } from "@/app/actions/openwebui";
import { getEneoPersonalChatStatusAction } from "@/app/actions/eneo";
import type { EneoPersonalChatStatus } from "@/lib/schemas/eneo";
import type { ProvisionLoadFailure } from "@/lib/net/integration-fetch";
import type { ServicePublishDestination } from "@/lib/schemas/service";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import { publicChannelBlockingGroups } from "@/lib/services/capability-groups";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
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
  /** The vendor can broker per-user SSO tokens and this deployment trusts an IdP for it. */
  perUserSsoAvailable?: boolean;
};

export type DestinationKind = "" | "direct_mcp" | "public_mcp" | "eneo" | "openwebui";

/** Flattened destination-choice state — one bag so handlers can persist next-values. */
export type DestinationState = {
  kind: DestinationKind;
  eneoConnectionId: string;
  /** Where in Eneo: a shared space (+ assistant) or every user's personal chat. */
  eneoSurface: "space" | "personal_chat";
  spaceId: string;
  spaceName: string | null;
  assistantId: string;
  assistantName: string | null;
  allowSpaceOnly: boolean;
  /** Personal chat: whether the server starts switched on in each user's chat. */
  personalChatDefaultOn: boolean;
  /** Broker per-user SSO tokens instead of installing the channel's static bearer. */
  perUserSso: boolean;
  owuiConnectionId: string;
  owuiModelMode: "create" | "existing";
  owuiModelId: string;
  owuiModelName: string | null;
  owuiCreateName: string;
  owuiBaseModelId: string;
};

/**
 * The persisted destination label for a personal-chat publication. A stable
 * English token (like the vendor labels) — the operator surface translates
 * the surface kind when it renders the channel, never this string.
 */
export const ENEO_PERSONAL_CHAT_LABEL = "Personal chat";

/** Slug-safe OpenWebUI preset id derived from the service slug. */
function owuiPresetId(serviceSlug: string): string {
  return `ladan-${serviceSlug}`;
}

function soleConnectionId(integration: DestinationIntegrationOption | undefined): string {
  return integration?.connections.length === 1 ? (integration.connections[0]?.id ?? "") : "";
}

/**
 * A fresh choice: direct MCP selected, single connections pre-picked, model
 * named after the service. Direct MCP is the default because it is the one
 * destination that always works — it needs no downstream instance, no stored
 * credential, and nothing provisioned. Starting there means the step is
 * answerable even when every integration is misconfigured, and picking an
 * integration stays a deliberate act rather than the only way out of an empty
 * radio group.
 */
export function emptyDestinationState(
  integrations: DestinationIntegrationOption[],
  serviceName: string,
): DestinationState {
  return {
    kind: "direct_mcp",
    eneoConnectionId: soleConnectionId(integrations.find((i) => i.key === "eneo")),
    eneoSurface: "space",
    spaceId: "",
    spaceName: null,
    assistantId: "",
    assistantName: null,
    allowSpaceOnly: false,
    personalChatDefaultOn: true,
    perUserSso: false,
    owuiConnectionId: soleConnectionId(integrations.find((i) => i.key === "openwebui")),
    owuiModelMode: "create",
    owuiModelId: "",
    owuiModelName: null,
    owuiCreateName: serviceName,
    owuiBaseModelId: "",
  };
}

/** Rehydrate the choice from a persisted setup draft so the builder resumes where it left off. */
export function destinationStateFromDraft(
  destination: ServicePublishDestination | undefined,
  integrations: DestinationIntegrationOption[],
  serviceName: string,
): DestinationState {
  const empty = emptyDestinationState(integrations, serviceName);
  if (destination === undefined) return empty;
  if (destination.kind === "direct_mcp") return { ...empty, kind: "direct_mcp" };
  if (destination.kind === "public_mcp") return { ...empty, kind: "public_mcp" };

  const { target, presentation } = destination;
  if (target.type === "eneo") {
    return {
      ...empty,
      kind: "eneo",
      eneoConnectionId: target.connectionId,
      eneoSurface: target.surface.kind,
      spaceId:
        target.surface.kind === "space" && target.surface.space.mode === "existing"
          ? target.surface.space.spaceId
          : "",
      spaceName: target.surface.kind === "space" ? presentation.destinationLabel : null,
      assistantId:
        target.surface.kind === "space" && target.surface.assistant?.mode === "existing"
          ? target.surface.assistant.assistantId
          : "",
      assistantName: presentation.surfaceLabel ?? null,
      allowSpaceOnly: destination.allowTargetWithoutUserSurface === true,
      personalChatDefaultOn:
        target.surface.kind === "personal_chat" ? target.surface.enabledByDefault : true,
      perUserSso: target.perUserSso === true,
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
  };
}

/** Fold the flattened choice state into the publish destination union (null = incomplete). */
export function buildDestination(
  s: DestinationState,
  serviceSlug: string,
): ServicePublishDestination | null {
  if (s.kind === "direct_mcp") return { kind: "direct_mcp" };
  if (s.kind === "public_mcp") return { kind: "public_mcp" };
  if (s.kind === "eneo" && s.eneoConnectionId && s.eneoSurface === "personal_chat") {
    return {
      kind: "integration",
      target: {
        type: "eneo",
        connectionId: s.eneoConnectionId,
        surface: { kind: "personal_chat", enabledByDefault: s.personalChatDefaultOn },
        ...(s.perUserSso ? { perUserSso: true } : {}),
      },
      presentation: {
        integrationLabel: "Eneo",
        destinationLabel: ENEO_PERSONAL_CHAT_LABEL,
      },
    };
  }
  if (s.kind === "eneo" && s.eneoConnectionId && s.spaceId) {
    return {
      kind: "integration",
      target: {
        type: "eneo",
        connectionId: s.eneoConnectionId,
        surface: {
          kind: "space",
          space: { mode: "existing", spaceId: s.spaceId },
          ...(s.assistantId
            ? { assistant: { mode: "existing" as const, assistantId: s.assistantId } }
            : {}),
        },
        ...(s.perUserSso ? { perUserSso: true } : {}),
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
    destination.target.surface.kind === "space" &&
    destination.target.surface.assistant === undefined &&
    destination.allowTargetWithoutUserSurface !== true
  );
}

/**
 * The public arm is refused for a service that declares session intake
 * (uploads, transcription, ingest) — the same predicate the publish command
 * enforces, asked here at the step that can still fix it.
 */
export function destinationBlocked(
  destination: ServicePublishDestination,
  capabilities: readonly Capability[],
): boolean {
  return destination.kind === "public_mcp" && publicChannelBlockingGroups(capabilities).length > 0;
}

/** Complete, allowed for this service, and reachable by a person — the single publish gate. */
export function destinationReady(
  destination: ServicePublishDestination | null,
  capabilities: readonly Capability[],
) {
  return (
    destination !== null &&
    !destinationNeedsSurface(destination) &&
    !destinationBlocked(destination, capabilities)
  );
}

/** The i18n key namespacing the copy for a chosen kind. */
function vendorKeyFor(
  kind: DestinationKind,
): "directMcp" | "publicMcp" | "eneo" | "openwebui" | null {
  if (kind === "direct_mcp") return "directMcp";
  if (kind === "public_mcp") return "publicMcp";
  if (kind === "") return null;
  return kind;
}

type Option = { id: string; name: string };

export type DestinationChooserProps = {
  serviceSlug: string;
  integrations: DestinationIntegrationOption[];
  /** The service's declared behavior — decides whether the public arm is offered. */
  capabilities: readonly Capability[];
  value: DestinationState;
  onChange: (patch: Partial<DestinationState>) => void;
  /** Where an operator lands back after leaving to configure an integration. */
  returnHref: string;
};

export function DestinationChooser({
  serviceSlug,
  integrations,
  capabilities,
  value,
  onChange,
  returnHref,
}: DestinationChooserProps) {
  const t = useTranslations("Services.builder.destination");
  const tGroups = useTranslations("Services.detail.behavior.group");
  const format = useFormatter();

  // Option lists, fetched lazily per connection and reset by their parent choice.
  const [spaces, setSpaces] = useState<Option[] | null>(null);
  const [assistants, setAssistants] = useState<Option[] | null>(null);
  const [owuiModels, setOwuiModels] = useState<Option[] | null>(null);
  const [owuiBaseModels, setOwuiBaseModels] = useState<Option[] | null>(null);
  // What the connected Eneo says about its personal chat (switch, support).
  // One cheap read per connection; the card shows the precondition before the
  // operator publishes instead of after.
  const [personalChat, setPersonalChat] = useState<PersonalChatReadiness>({
    connectionId: "",
    status: null,
    failed: false,
  });
  // One failure slot: only one integration is selected at a time, and every
  // load under it (spaces → assistants) fails for the same reason. Loading the
  // options IS the connection probe, so this doubles as the connection's health.
  const [failure, setFailure] = useState<ChooserFailure | null>(null);

  // Async fetches only mutate state in .then — safe from any call site.
  const loadList = useCallback(
    (
      setList: (items: Option[]) => void,
      load: () => Promise<{ ok: true; items: Option[] } | ProvisionLoadFailure>,
    ) => {
      const run = () => {
        setFailure(null);
        load()
          .then((result) => {
            if (result.ok) {
              setList(result.items);
            } else {
              // A refused key and an unreachable host need different fixes, and
              // neither is the operator's fault here — show the classified state
              // in place, next to the picker it broke, with a way back to the
              // connection. Never the vendor's raw message: it is untranslated,
              // it leaks response bodies, and in production Next.js replaces it
              // with an opaque digest anyway.
              setList([]);
              setFailure({ failure: result, retry: run });
            }
          })
          .catch(() => {
            setList([]);
            setFailure({ failure: null, retry: run });
          });
      };
      run();
    },
    [],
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
  // The latest connection asked about; a slower answer for an earlier pick
  // is dropped. "Loading" is the readiness not matching the chosen connection
  // yet, so nothing is set synchronously here.
  const personalChatReqRef = useRef("");
  const fetchPersonalChatStatus = useCallback((connectionId: string) => {
    personalChatReqRef.current = connectionId;
    getEneoPersonalChatStatusAction({ connectionId })
      .then((status) => {
        if (personalChatReqRef.current !== connectionId) return;
        setPersonalChat({ connectionId, status, failed: false });
      })
      .catch(() => {
        if (personalChatReqRef.current !== connectionId) return;
        setPersonalChat({ connectionId, status: null, failed: true });
      });
  }, []);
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
      if (personalChatReqRef.current !== value.eneoConnectionId) {
        fetchPersonalChatStatus(value.eneoConnectionId);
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
    fetchPersonalChatStatus,
    fetchOwuiModels,
    fetchOwuiBaseModels,
  ]);

  // Event-driven selection: changing a choice resets what depends on it and
  // fetches the next level down.
  function selectKind(kind: DestinationKind) {
    onChange({ kind });
    setFailure(null);
    if (kind === "eneo" && value.eneoConnectionId) {
      if (spaces === null) fetchSpaces(value.eneoConnectionId);
      if (personalChatReqRef.current !== value.eneoConnectionId) {
        fetchPersonalChatStatus(value.eneoConnectionId);
      }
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
    if (connectionId) {
      fetchSpaces(connectionId);
      fetchPersonalChatStatus(connectionId);
    }
  }

  function selectEneoSurface(eneoSurface: DestinationState["eneoSurface"]) {
    onChange({
      eneoSurface,
      // The personal chat has no space or assistant; leaving a stale pick
      // around would fold into the wrong destination on the next render.
      ...(eneoSurface === "personal_chat"
        ? {
            spaceId: "",
            spaceName: null,
            assistantId: "",
            assistantName: null,
            allowSpaceOnly: false,
          }
        : {}),
    });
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

  // Direct MCP leads because it is the default (see `emptyDestinationState`) and
  // the one option with no downstream prerequisite; configured integrations come
  // next, and integrations with no connection sit last, disabled.
  const configured = integrations.filter((i) => i.connections.length > 0);
  const unconfigured = integrations.filter((i) => i.connections.length === 0);
  const selectedIntegration = configured.find((i) => i.key === value.kind);
  const destination = buildDestination(value, serviceSlug);
  const vendorKey = vendorKeyFor(value.kind);
  // Session-intake behaviors keep the public arm off the table, with the
  // groups to switch off named in the operator's own vocabulary.
  const publicBlockingGroups = publicChannelBlockingGroups(capabilities);

  return (
    <div className="grid gap-4">
      <RadioGroup
        aria-label={t("title")}
        value={value.kind}
        onValueChange={(next) => next && selectKind(next as DestinationKind)}
      >
        <RadioGroupCard
          value="direct_mcp"
          title={t("directMcp.title")}
          description={t("directMcp.body")}
        />
        <RadioGroupCard
          value="public_mcp"
          title={t("publicMcp.title")}
          description={t("publicMcp.body")}
          disabled={publicBlockingGroups.length > 0}
        >
          {publicBlockingGroups.length > 0 ? (
            <span className="text-warning block text-[11px] leading-relaxed">
              {t("publicMcp.blockedByBehavior", {
                groups: format.list(publicBlockingGroups.map((group) => tGroups(group))),
              })}
            </span>
          ) : null}
        </RadioGroupCard>
        {configured.map((integration) => (
          <RadioGroupCard
            key={integration.key}
            value={integration.key}
            title={integration.vendorLabel}
            description={t(`${integration.key}.body`)}
          />
        ))}
      </RadioGroup>

      {/*
       * An integration with no connection is NOT a radio: it cannot be chosen,
       * and a disabled radio card is a dead end that says "no" without saying
       * how. It renders here instead, immediately under the group so the stack
       * still reads as one list of destinations, as a row that IS the link to
       * go configure it. Keeping it out of the group also keeps the group
       * holding radios and nothing else (see the module note) — a link nested
       * in a RadioGroupCard's label would be swallowed by the label's click
       * target and dimmed by its disabled opacity.
       */}
      {unconfigured.map((integration) => (
        <ConnectIntegrationRow
          key={integration.key}
          vendorLabel={integration.vendorLabel}
          reason={t("notConfigured")}
          cta={t("configureCta", { vendor: integration.vendorLabel })}
          href={`${integration.hubHref}?next=${encodeURIComponent(returnHref)}`}
        />
      ))}

      {value.kind === "public_mcp" ? (
        <div className="border-warning/40 grid gap-1.5 rounded-lg border px-4 py-4">
          <p className="text-warning text-[12px] leading-relaxed font-medium">
            {t("publicMcp.warning")}
          </p>
          <p className="text-muted-foreground text-[12px] leading-relaxed">
            {t("publicMcp.membershipNote")}
          </p>
        </div>
      ) : null}

      {selectedIntegration ? (
        <div className="border-border-subtle bg-surface-2/40 grid gap-4 rounded-lg border px-4 py-4">
          {failure ? (
            <ConnectionFailureAlert
              failure={failure}
              vendorLabel={selectedIntegration.vendorLabel}
              settingsHref={`${selectedIntegration.hubHref}?next=${encodeURIComponent(returnHref)}`}
            />
          ) : null}
          {selectedIntegration.key === "eneo" ? (
            <EneoFields
              connections={selectedIntegration.connections}
              value={value}
              spaces={spaces}
              assistants={assistants}
              personalChat={personalChat}
              ssoAvailable={selectedIntegration.perUserSsoAvailable === true}
              blocked={failure !== null}
              onConnection={selectEneoConnection}
              onSurface={selectEneoSurface}
              onDefaultOn={(personalChatDefaultOn) => onChange({ personalChatDefaultOn })}
              onSso={(perUserSso) => onChange({ perUserSso })}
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
              blocked={failure !== null}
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

      {/* Who reaches the service, stated once the destination is complete. The
          public arm says it in its own warning box above. */}
      {destination !== null && vendorKey !== null && vendorKey !== "publicMcp" ? (
        <div className="border-border-subtle flex items-start gap-2.5 rounded-lg border px-4 py-4">
          <ShieldCheck className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
          <p className="text-muted-foreground text-[12px] leading-relaxed">
            {vendorKey === "eneo" && value.eneoSurface === "personal_chat"
              ? t("eneo.personalChatMembershipNote")
              : t(`${vendorKey}.membershipNote`)}
          </p>
        </div>
      ) : null}

      <DestinationChecklist steps={checklistSteps(value, destination)} />
    </div>
  );
}

/**
 * A destination that could exist but has no connection yet. Sized like a
 * `RadioGroupCard` so it keeps the list's rhythm, but dashed and radio-less
 * because it is a door, not a choice — and the whole row is the door, with the
 * call to action sitting where the row ends rather than orphaned below the
 * group.
 */
function ConnectIntegrationRow({
  vendorLabel,
  reason,
  cta,
  href,
}: {
  vendorLabel: string;
  reason: string;
  cta: string;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="group border-input hover:border-brand-ring hover:bg-surface-2 focus-visible:border-ring focus-visible:ring-ring/50 flex items-start gap-3 rounded-lg border border-dashed p-3 text-sm transition-colors focus-visible:ring-[3px] focus-visible:outline-none"
    >
      <Plus
        className="text-muted-foreground group-hover:text-brand mt-0.5 size-4 shrink-0"
        aria-hidden
      />
      <span className="grid min-w-0 gap-0.5">
        <span className="text-foreground font-medium">{vendorLabel}</span>
        <span className="text-muted-foreground text-[11px] leading-relaxed">{reason}</span>
      </span>
      <span className="text-brand ml-auto inline-flex shrink-0 items-center gap-1 self-center text-[12px] font-semibold group-hover:underline">
        {cta}
        <ArrowRight className="size-3.5" aria-hidden />
      </span>
    </Link>
  );
}

/** One requirement of the chosen destination, and whether it is satisfied yet. */
type ChecklistStep = { id: string; done: boolean };

/**
 * What the chosen destination still needs, in the order the fields appear. The
 * publish gate (`destinationReady`) is a single boolean, which leaves a disabled
 * Continue button with no explanation — especially for the eneo arm, where the
 * missing piece is as often the assistant as the space. This spells the same
 * gate out step by step. The MCP arms have no fields, so they get no list.
 */
function checklistSteps(
  value: DestinationState,
  destination: ServicePublishDestination | null,
): ChecklistStep[] {
  if (value.kind === "eneo" && value.eneoSurface === "personal_chat") {
    return [
      { id: "connection", done: Boolean(value.eneoConnectionId) },
      { id: "surface", done: destination !== null },
    ];
  }
  if (value.kind === "eneo") {
    return [
      { id: "connection", done: Boolean(value.eneoConnectionId) },
      { id: "space", done: Boolean(value.spaceId) },
      // Space-only publishing is a deliberate override, not a skipped step.
      { id: "assistant", done: Boolean(value.assistantId) || value.allowSpaceOnly },
    ];
  }
  if (value.kind === "openwebui") {
    return [
      { id: "connection", done: Boolean(value.owuiConnectionId) },
      { id: "model", done: destination !== null },
    ];
  }
  return [];
}

function DestinationChecklist({ steps }: { steps: ChecklistStep[] }) {
  const t = useTranslations("Services.builder.destination.checklist");
  if (steps.length === 0) return null;
  const done = steps.filter((step) => step.done).length;
  const complete = done === steps.length;

  return (
    <div className="border-border-subtle grid gap-2 rounded-lg border px-4 py-3">
      <p className="flex items-center gap-1.5 text-[12px] font-medium">
        {complete ? <CircleCheck className="text-success size-3.5 shrink-0" aria-hidden /> : null}
        {complete ? t("ready") : t("progress", { done, total: steps.length })}
      </p>
      <ul className="grid gap-1">
        {steps.map((step) => (
          <li key={step.id} className="flex items-center gap-2 text-[12px]">
            {step.done ? (
              <Check className="text-success size-3.5 shrink-0" aria-hidden />
            ) : (
              <Circle className="text-muted-foreground/40 size-3.5 shrink-0" aria-hidden />
            )}
            <span className={step.done ? "text-muted-foreground" : undefined}>
              {t(`steps.${step.id}`)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A failed option load: the classified failure (`null` = unclassified), plus how to retry it. */
type ChooserFailure = { failure: ProvisionLoadFailure | null; retry: () => void };

/**
 * The connection answered badly. Names the fix — re-paste the key, check the
 * address — instead of the status code, and links to the integration's own page
 * with a `next` so the operator lands back on this step after fixing it.
 */
function ConnectionFailureAlert({
  failure,
  vendorLabel,
  settingsHref,
}: {
  failure: ChooserFailure;
  vendorLabel: string;
  settingsHref: string;
}) {
  const t = useTranslations("Integrations.health");
  // An unclassified throw still gets operator-readable copy — the raw message is
  // untranslated and, in production, replaced by an opaque Next.js digest.
  const kind = failure.failure?.kind ?? "error";
  const Icon =
    kind === "unauthorized" ? KeyRound : kind === "unreachable" ? CircleSlash : TriangleAlert;

  return (
    <Alert variant="destructive">
      <Icon />
      <AlertTitle>{t(`${kind}.title`, { vendor: vendorLabel })}</AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>{t(`${kind}.fix`, { vendor: vendorLabel })}</p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={failure.retry}
            className="text-destructive font-medium underline underline-offset-3"
          >
            {t("retry")}
          </button>
          <Link href={settingsHref} className="font-medium underline underline-offset-3">
            {t("checkConnection")}
          </Link>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/** Live "the key works and sees N destinations" line, shown once a load succeeds. */
function ConnectionOkLine({ vendorLabel, count }: { vendorLabel: string; count: number }) {
  const t = useTranslations("Integrations.health");
  return (
    <p className="text-muted-foreground flex items-center gap-1.5 text-[12px]">
      <CircleCheck className="text-success size-3.5 shrink-0" aria-hidden />
      {t("ok", { vendor: vendorLabel, count })}
    </p>
  );
}

/**
 * One vendor-field dropdown. Base UI's Select treats only `null` — never `""` —
 * as "no selection": that's what turns on the trigger's placeholder state
 * (muted `data-placeholder` styling), and a children render function bypasses
 * the `placeholder` prop entirely, so it must render the placeholder itself.
 * Modeling the empty choice as `""` rendered a blank trigger instead.
 */
function OptionSelect({
  id,
  value,
  options,
  placeholder,
  onValueChange,
}: {
  id: string;
  /** `""` = nothing chosen (the chooser state's empty representation). */
  value: string;
  options: Option[];
  placeholder: string;
  onValueChange: (id: string) => void;
}) {
  return (
    <Select value={value || null} onValueChange={(v) => onValueChange(v ?? "")}>
      <SelectTrigger id={id} className="w-full max-w-96">
        <SelectValue>
          {(v) => (v == null ? placeholder : (options.find((o) => o.id === v)?.name ?? String(v)))}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The personal-chat readiness read for the chosen connection (null status = loading). */
type PersonalChatReadiness = {
  connectionId: string;
  status: EneoPersonalChatStatus | null;
  failed: boolean;
};

function EneoFields({
  connections,
  value,
  spaces,
  assistants,
  personalChat,
  ssoAvailable,
  blocked,
  onConnection,
  onSurface,
  onDefaultOn,
  onSso,
  onSpace,
  onAssistant,
  onSpaceOnly,
}: {
  connections: { id: string; label: string }[];
  value: DestinationState;
  spaces: Option[] | null;
  assistants: Option[] | null;
  personalChat: PersonalChatReadiness;
  /** Show the per-user SSO toggle (vendor brokers ID-JAG and an issuer is trusted). */
  ssoAvailable: boolean;
  /** The connection failed — its dependent pickers would only offer empty lists. */
  blocked: boolean;
  onConnection: (id: string) => void;
  onSurface: (kind: DestinationState["eneoSurface"]) => void;
  onDefaultOn: (on: boolean) => void;
  onSso: (on: boolean) => void;
  onSpace: (id: string) => void;
  onAssistant: (id: string) => void;
  onSpaceOnly: (value: boolean) => void;
}) {
  const t = useTranslations("Services.builder.destination.eneo");
  const readiness = personalChat.connectionId === value.eneoConnectionId ? personalChat : null;
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor="dest-connection">{t("connectionLabel")}</Label>
        <OptionSelect
          id="dest-connection"
          value={value.eneoConnectionId}
          options={connections.map((c) => ({ id: c.id, name: c.label }))}
          placeholder={t("connectionPlaceholder")}
          onValueChange={onConnection}
        />
        {!blocked && value.eneoConnectionId && spaces !== null ? (
          <ConnectionOkLine vendorLabel="Eneo" count={spaces.length} />
        ) : null}
      </div>

      {value.eneoConnectionId && !blocked ? (
        <div className="grid gap-1.5">
          <Label>{t("surfaceLabel")}</Label>
          <RadioGroup
            aria-label={t("surfaceLabel")}
            className="grid gap-2"
            value={value.eneoSurface}
            onValueChange={(v) => v && onSurface(v as DestinationState["eneoSurface"])}
          >
            <RadioGroupCard
              value="space"
              title={t("surfaceSpace")}
              description={t("surfaceSpaceHint")}
            />
            <RadioGroupCard
              value="personal_chat"
              title={t("surfacePersonalChat")}
              description={t("surfacePersonalChatHint")}
              disabled={readiness?.status !== null && readiness?.status?.supported === false}
            />
          </RadioGroup>
        </div>
      ) : null}

      {value.eneoConnectionId && !blocked && value.eneoSurface === "personal_chat" ? (
        <>
          <PersonalChatReadinessLine readiness={readiness} />
          <div className="flex items-start gap-3">
            <Switch
              id="dest-personal-default"
              checked={value.personalChatDefaultOn}
              onCheckedChange={(next) => onDefaultOn(next === true)}
            />
            <div className="grid gap-0.5">
              <Label htmlFor="dest-personal-default">{t("personalChatDefaultOn")}</Label>
              <p className="text-muted-foreground text-[11px] leading-relaxed">
                {t("personalChatDefaultOnHint")}
              </p>
            </div>
          </div>
        </>
      ) : null}

      {value.eneoConnectionId && !blocked && value.eneoSurface === "space" ? (
        <div className="grid gap-1.5">
          <Label htmlFor="dest-space">{t("spaceLabel")}</Label>
          {spaces === null ? (
            <LoadingLine label={t("loadingSpaces")} />
          ) : (
            <OptionSelect
              id="dest-space"
              value={value.spaceId}
              options={spaces}
              placeholder={t("spacePlaceholder")}
              onValueChange={onSpace}
            />
          )}
        </div>
      ) : null}

      {value.spaceId && !blocked && value.eneoSurface === "space" ? (
        <div className="grid gap-1.5">
          <Label htmlFor="dest-assistant">{t("assistantLabel")}</Label>
          {assistants === null ? (
            <LoadingLine label={t("loadingAssistants")} />
          ) : (
            <OptionSelect
              id="dest-assistant"
              value={value.assistantId}
              options={assistants}
              placeholder={t("assistantPlaceholder")}
              onValueChange={onAssistant}
            />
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

      {/* Per-user SSO: shown only when this deployment can actually broker
          it. Both surfaces take it — for the personal chat it is the way each
          user's own identity narrows what the whole tenant can otherwise reach. */}
      {value.eneoConnectionId && !blocked && ssoAvailable ? (
        <div className="flex items-start gap-3">
          <Checkbox
            id="dest-eneo-sso"
            checked={value.perUserSso}
            onCheckedChange={(next) => onSso(next === true)}
            className="mt-0.5"
          />
          <div className="grid gap-0.5">
            <Label htmlFor="dest-eneo-sso">{t("ssoLabel")}</Label>
            <p className="text-muted-foreground text-[11px] leading-relaxed">{t("ssoHint")}</p>
          </div>
        </div>
      ) : null}
    </>
  );
}

/**
 * The precondition Ladan cannot fix itself: Eneo's tenant switch for tools in
 * the personal assistant. Read before publishing so the operator learns it
 * here, with the link to the Eneo page, instead of from an unwired channel.
 */
function PersonalChatReadinessLine({ readiness }: { readiness: PersonalChatReadiness | null }) {
  const t = useTranslations("Services.builder.destination.eneo");
  if (!readiness || (readiness.status === null && !readiness.failed)) {
    return <LoadingLine label={t("personalChatChecking")} />;
  }
  if (readiness.failed) {
    return (
      <p className="text-warning text-[12px] leading-relaxed">{t("personalChatStatusFailed")}</p>
    );
  }
  const status = readiness.status!;
  if (!status.supported) {
    return (
      <p className="text-warning text-[12px] leading-relaxed">{t("personalChatUnsupported")}</p>
    );
  }
  if (status.toolsEnabled) {
    return (
      <p className="text-success inline-flex items-start gap-2 text-[12px] leading-relaxed">
        <CircleCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        {t("personalChatEnabled")}
      </p>
    );
  }
  return (
    <div className="border-warning/40 grid gap-1.5 rounded-lg border px-4 py-3">
      <p className="text-warning inline-flex items-start gap-2 text-[12px] leading-relaxed">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        {t("personalChatDisabled")}
      </p>
      <a
        href={status.adminHref}
        target="_blank"
        rel="noreferrer"
        className="text-foreground inline-flex w-fit items-center gap-1 text-[12px] font-medium underline underline-offset-2"
      >
        {t("personalChatOpenEneo")}
        <ExternalLink className="size-3.5" aria-hidden />
      </a>
    </div>
  );
}

function OwuiFields({
  connections,
  value,
  models,
  baseModels,
  blocked,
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
  /** The connection failed — its dependent pickers would only offer empty lists. */
  blocked: boolean;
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
        <OptionSelect
          id="dest-owui-connection"
          value={value.owuiConnectionId}
          options={connections.map((c) => ({ id: c.id, name: c.label }))}
          placeholder={t("connectionPlaceholder")}
          onValueChange={onConnection}
        />
        {!blocked && value.owuiConnectionId && models !== null ? (
          <ConnectionOkLine vendorLabel="OpenWebUI" count={models.length} />
        ) : null}
      </div>

      {value.owuiConnectionId && !blocked ? (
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
                  <OptionSelect
                    id="dest-owui-base"
                    value={value.owuiBaseModelId}
                    options={baseModels}
                    placeholder={t("baseModelPlaceholder")}
                    onValueChange={onBaseModel}
                  />
                )}
              </div>
            </>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="dest-owui-model">{t("modelLabel")}</Label>
              {models === null ? (
                <LoadingLine label={t("loadingModels")} />
              ) : (
                <OptionSelect
                  id="dest-owui-model"
                  value={value.owuiModelId}
                  options={models}
                  placeholder={t("modelPlaceholder")}
                  onValueChange={onModel}
                />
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
