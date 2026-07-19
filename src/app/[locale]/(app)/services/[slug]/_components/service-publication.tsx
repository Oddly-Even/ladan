"use client";

/**
 * Day-two publication controls on the service page: publish the service
 * (destination chooser — direct MCP always available, plus every configured
 * integration from the registry), retry a failed publication, and unpublish
 * (teardown + revoke, confirmed). All of them call the service-owned
 * orchestration commands — the operator never assembles grants or bindings by
 * hand. A direct-MCP publish swaps the dialog to the one-time credential
 * reveal (endpoint URLs + bearer) before closing.
 */
import { useState } from "react";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Link } from "@/i18n/navigation";
import { publishServiceChannelAction, retryServiceChannelAction } from "@/app/actions/services";
import {
  listServiceDestinationsAction,
  listServiceUserSurfacesAction,
} from "@/app/actions/provisioning";
import { listOpenWebUiBaseModelsAction } from "@/app/actions/openwebui";
import type { ServicePublishDestination } from "@/lib/schemas/service";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyRow } from "@/components/ui/copy-row";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type PublishIntegrationOption = {
  key: "eneo" | "openwebui";
  vendorLabel: string;
  hubHref: string;
  connections: { id: string; label: string }[];
};

export function RetryPublicationButton({ slug, apiKeyId }: { slug: string; apiKeyId: string }) {
  const t = useTranslations("Services.detail.publication");
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  function retry() {
    if (busy) return;
    setBusy(true);
    void (async () => {
      try {
        const detail = await retryServiceChannelAction(slug, apiKeyId);
        const channel = detail.channels.find((c) => c.apiKeyId === apiKeyId);
        if (channel?.lastOperationError) {
          toast.error(t("retryFailed"), { description: channel.lastOperationError });
        } else {
          toast.success(t("retrySucceeded"));
        }
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <Button size="sm" variant="outline" onClick={retry} disabled={busy}>
      {busy ? (
        <Loader2 className="size-3 animate-spin" aria-hidden />
      ) : (
        <RefreshCw className="size-3" aria-hidden />
      )}
      {t("retryCta")}
    </Button>
  );
}

type Option = { id: string; name: string };
type Kind = "direct_mcp" | "eneo" | "openwebui";

export function PublishChannelDialog({
  slug,
  serviceName,
  integrations,
  variant = "default",
}: {
  slug: string;
  serviceName: string;
  integrations: PublishIntegrationOption[];
  variant?: "default" | "link";
}) {
  const t = useTranslations("Services.builder.destination");
  const tPub = useTranslations("Services.detail.publication");
  const tReview = useTranslations("Services.builder.review");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("direct_mcp");
  const [acknowledged, setAcknowledged] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [credential, setCredential] = useState<{
    cleartext: string;
    endpoints: { slug: string; name: string; mcpUrl: string }[];
  } | null>(null);

  const eneo = integrations.find((i) => i.key === "eneo");
  const owui = integrations.find((i) => i.key === "openwebui");

  // Eneo cascade
  const [connectionId, setConnectionId] = useState(
    eneo?.connections.length === 1 ? (eneo.connections[0]?.id ?? "") : "",
  );
  const [spaces, setSpaces] = useState<Option[] | null>(null);
  const [spaceId, setSpaceId] = useState("");
  const [assistants, setAssistants] = useState<Option[] | null>(null);
  const [assistantId, setAssistantId] = useState("");
  const [allowSpaceOnly, setAllowSpaceOnly] = useState(false);

  // OpenWebUI model choice
  const [owuiConnectionId, setOwuiConnectionId] = useState(
    owui?.connections.length === 1 ? (owui.connections[0]?.id ?? "") : "",
  );
  const [owuiModelMode, setOwuiModelMode] = useState<"create" | "existing">("create");
  const [owuiModels, setOwuiModels] = useState<Option[] | null>(null);
  const [owuiModelId, setOwuiModelId] = useState("");
  const [owuiBaseModels, setOwuiBaseModels] = useState<Option[] | null>(null);
  const [owuiBaseModelId, setOwuiBaseModelId] = useState("");
  const [owuiCreateName, setOwuiCreateName] = useState(serviceName);

  function loadList(
    setList: (items: Option[]) => void,
    load: () => Promise<{ ok: true; items: Option[] } | { ok: false; baseUrl: string }>,
  ) {
    load()
      .then((result) => {
        if (result.ok) {
          setList(result.items);
        } else {
          setList([]);
          toast.error(t("unreachable", { baseUrl: result.baseUrl }));
        }
      })
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
  }

  function selectKind(next: Kind) {
    setKind(next);
    setAcknowledged(false);
    if (next === "eneo" && connectionId && spaces === null) {
      loadList(setSpaces, () => listServiceDestinationsAction("eneo", connectionId));
    }
    if (next === "openwebui" && owuiConnectionId) {
      if (owuiModels === null) {
        loadList(setOwuiModels, () => listServiceDestinationsAction("openwebui", owuiConnectionId));
      }
      if (owuiBaseModels === null) {
        loadList(setOwuiBaseModels, () => listOpenWebUiBaseModelsAction(owuiConnectionId));
      }
    }
  }

  function selectConnection(next: string) {
    setConnectionId(next);
    setSpaces(null);
    setSpaceId("");
    setAssistants(null);
    setAssistantId("");
    setAcknowledged(false);
    setAllowSpaceOnly(false);
    if (next) loadList(setSpaces, () => listServiceDestinationsAction("eneo", next));
  }

  function selectSpace(next: string) {
    setSpaceId(next);
    setAssistants(null);
    setAssistantId("");
    setAcknowledged(false);
    setAllowSpaceOnly(false);
    if (!connectionId || !next) return;
    loadList(setAssistants, () => listServiceUserSurfacesAction("eneo", connectionId, next));
  }

  function selectOwuiConnection(next: string) {
    setOwuiConnectionId(next);
    setOwuiModels(null);
    setOwuiModelId("");
    setOwuiBaseModels(null);
    setOwuiBaseModelId("");
    setAcknowledged(false);
    if (next) {
      loadList(setOwuiModels, () => listServiceDestinationsAction("openwebui", next));
      loadList(setOwuiBaseModels, () => listOpenWebUiBaseModelsAction(next));
    }
  }

  function buildDestination(): ServicePublishDestination | null {
    if (kind === "direct_mcp") return { kind: "direct_mcp" };
    if (kind === "eneo" && connectionId && spaceId) {
      const spaceName = spaces?.find((s) => s.id === spaceId)?.name;
      const assistantName = assistants?.find((a) => a.id === assistantId)?.name;
      return {
        kind: "integration",
        target: {
          type: "eneo",
          connectionId,
          space: { mode: "existing", spaceId },
          ...(assistantId ? { assistant: { mode: "existing" as const, assistantId } } : {}),
        },
        presentation: {
          integrationLabel: "Eneo",
          destinationLabel: spaceName ?? spaceId,
          ...(assistantName ? { surfaceLabel: assistantName } : {}),
        },
        ...(allowSpaceOnly ? { allowTargetWithoutUserSurface: true as const } : {}),
      };
    }
    if (kind === "openwebui" && owuiConnectionId) {
      if (owuiModelMode === "existing" && owuiModelId) {
        return {
          kind: "integration",
          target: {
            type: "openwebui",
            connectionId: owuiConnectionId,
            model: { mode: "existing", modelId: owuiModelId },
          },
          presentation: {
            integrationLabel: "OpenWebUI",
            destinationLabel: owuiModels?.find((m) => m.id === owuiModelId)?.name ?? owuiModelId,
          },
        };
      }
      if (owuiModelMode === "create" && owuiCreateName.trim() && owuiBaseModelId) {
        return {
          kind: "integration",
          target: {
            type: "openwebui",
            connectionId: owuiConnectionId,
            model: {
              mode: "create",
              id: `ladan-${slug}`,
              name: owuiCreateName.trim(),
              baseModelId: owuiBaseModelId,
            },
          },
          presentation: { integrationLabel: "OpenWebUI", destinationLabel: owuiCreateName.trim() },
        };
      }
    }
    return null;
  }

  const destination = buildDestination();
  const needsSurface = kind === "eneo" && destination !== null && !assistantId && !allowSpaceOnly;
  const ready = destination !== null && !needsSurface && acknowledged;
  const vendorKey = kind === "direct_mcp" ? "directMcp" : kind;

  function publish() {
    if (!destination || !ready || publishing) return;
    setPublishing(true);
    void (async () => {
      try {
        const result = await publishServiceChannelAction(slug, {
          destination,
          acknowledgeAccess: true,
        });
        if (result.credential) {
          setCredential({
            cleartext: result.credential.cleartext,
            endpoints: result.credential.endpoints,
          });
          router.refresh();
          return;
        }
        const failed = result.detail.channels.find(
          (c) => c.mode === "managed_integration" && c.lastOperationError,
        );
        if (failed) {
          toast.error(tPub("publishFailed"), { description: failed.lastOperationError });
        } else {
          toast.success(tPub("publishSucceeded"));
        }
        setOpen(false);
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      } finally {
        setPublishing(false);
      }
    })();
  }

  function onOpenChange(next: boolean) {
    if (!next && credential !== null) {
      // Closing after a direct publish — the one-time key is gone with it.
      setCredential(null);
    }
    setOpen(next);
  }

  const trigger =
    variant === "link" ? (
      <button
        type="button"
        className="text-brand inline-flex items-center gap-1 text-[12.5px] font-medium underline-offset-4 hover:underline"
      >
        <Send className="size-3.5" aria-hidden />
        {tPub("publishCta")}
      </button>
    ) : (
      <Button type="button" size="sm">
        <Send className="size-3.5" aria-hidden />
        {tPub("publishCta")}
      </Button>
    );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger render={trigger} />
      <DialogContent className="sm:max-w-lg">
        {credential !== null ? (
          <>
            <DialogHeader>
              <DialogTitle>{tReview("credentialTitle")}</DialogTitle>
              <DialogDescription>{tReview("credentialLede")}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-4">
              {credential.endpoints.map((endpoint) => (
                <CopyRow
                  key={endpoint.slug}
                  label={tReview("credentialEndpoint", { name: endpoint.name })}
                  value={endpoint.mcpUrl}
                  copyAria={tReview("credentialCopy")}
                />
              ))}
              <CopyRow
                label={tReview("credentialKey")}
                value={credential.cleartext}
                copyAria={tReview("credentialCopy")}
              />
              <p className="text-warning text-[12px] leading-relaxed">
                {tReview("credentialShownOnce")}
              </p>
            </div>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>{tReview("credentialDone")}</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{tPub("publishTitle")}</DialogTitle>
              <DialogDescription>{tPub("publishLede")}</DialogDescription>
            </DialogHeader>

            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="pub-kind">{t("kindLabel")}</Label>
                <Select value={kind} onValueChange={(v) => v && selectKind(v as Kind)}>
                  <SelectTrigger id="pub-kind">
                    <SelectValue>
                      {(v) =>
                        v === "direct_mcp"
                          ? t("directMcp.title")
                          : (integrations.find((i) => i.key === v)?.vendorLabel ?? String(v))
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="direct_mcp">{t("directMcp.title")}</SelectItem>
                    {integrations.map((integration) => (
                      <SelectItem
                        key={integration.key}
                        value={integration.key}
                        disabled={integration.connections.length === 0}
                      >
                        {integration.vendorLabel}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {integrations.some((i) => i.connections.length === 0) ? (
                  <p className="text-muted-foreground text-[11.5px]">
                    {t("notConfigured")}{" "}
                    <Link
                      href="/integrations"
                      className="text-brand underline-offset-4 hover:underline"
                    >
                      {t("configureCta", { vendor: "" }).trim()}
                    </Link>
                  </p>
                ) : null}
              </div>

              {kind === "direct_mcp" ? (
                <p className="text-muted-foreground text-[12.5px] leading-relaxed">
                  {t("directMcp.body")}
                </p>
              ) : null}

              {kind === "eneo" && eneo ? (
                <>
                  <div className="grid gap-1.5">
                    <Label htmlFor="pub-connection">{t("eneo.connectionLabel")}</Label>
                    <Select value={connectionId} onValueChange={(v) => selectConnection(v ?? "")}>
                      <SelectTrigger id="pub-connection">
                        <SelectValue placeholder={t("eneo.connectionPlaceholder")}>
                          {(v) => eneo.connections.find((c) => c.id === v)?.label ?? String(v)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {eneo.connections.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {connectionId ? (
                    <div className="grid gap-1.5">
                      <Label htmlFor="pub-space">{t("eneo.spaceLabel")}</Label>
                      {spaces === null ? (
                        <BusyLine label={t("eneo.loadingSpaces")} />
                      ) : (
                        <Select value={spaceId} onValueChange={(v) => selectSpace(v ?? "")}>
                          <SelectTrigger id="pub-space">
                            <SelectValue placeholder={t("eneo.spacePlaceholder")}>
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

                  {spaceId ? (
                    <div className="grid gap-1.5">
                      <Label htmlFor="pub-assistant">{t("eneo.assistantLabel")}</Label>
                      {assistants === null ? (
                        <BusyLine label={t("eneo.loadingAssistants")} />
                      ) : (
                        <Select
                          value={assistantId}
                          onValueChange={(value) => {
                            setAssistantId(value ?? "");
                            setAcknowledged(false);
                            setAllowSpaceOnly(false);
                          }}
                        >
                          <SelectTrigger id="pub-assistant">
                            <SelectValue placeholder={t("eneo.assistantPlaceholder")}>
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
                      <p className="text-muted-foreground text-[11.5px]">
                        {t("eneo.assistantHint")}
                      </p>
                      <button
                        type="button"
                        className="text-muted-foreground hover:text-foreground w-fit text-[12px] underline underline-offset-4"
                        onClick={() => {
                          setAllowSpaceOnly((value) => !value);
                          setAssistantId("");
                          setAcknowledged(false);
                        }}
                      >
                        {allowSpaceOnly ? t("eneo.spaceOnlyDisable") : t("eneo.spaceOnlyEnable")}
                      </button>
                      {allowSpaceOnly ? (
                        <p className="text-warning text-[12px] leading-relaxed">
                          {t("eneo.spaceOnlyWarning")}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : null}

              {kind === "openwebui" && owui ? (
                <>
                  <div className="grid gap-1.5">
                    <Label htmlFor="pub-owui-connection">{t("openwebui.connectionLabel")}</Label>
                    <Select
                      value={owuiConnectionId}
                      onValueChange={(v) => selectOwuiConnection(v ?? "")}
                    >
                      <SelectTrigger id="pub-owui-connection">
                        <SelectValue placeholder={t("openwebui.connectionPlaceholder")}>
                          {(v) => owui.connections.find((c) => c.id === v)?.label ?? String(v)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {owui.connections.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {owuiConnectionId ? (
                    <>
                      <div className="flex flex-wrap gap-4 text-[12.5px]">
                        <label className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="pub-owui-model-mode"
                            checked={owuiModelMode === "create"}
                            onChange={() => {
                              setOwuiModelMode("create");
                              setAcknowledged(false);
                            }}
                          />
                          {t("openwebui.modelModeCreate")}
                        </label>
                        <label className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="pub-owui-model-mode"
                            checked={owuiModelMode === "existing"}
                            onChange={() => {
                              setOwuiModelMode("existing");
                              setAcknowledged(false);
                            }}
                          />
                          {t("openwebui.modelModeExisting")}
                        </label>
                      </div>

                      {owuiModelMode === "create" ? (
                        <>
                          <div className="grid gap-1.5">
                            <Label htmlFor="pub-owui-name">{t("openwebui.modelNameLabel")}</Label>
                            <Input
                              id="pub-owui-name"
                              value={owuiCreateName}
                              onChange={(e) => {
                                setOwuiCreateName(e.currentTarget.value);
                                setAcknowledged(false);
                              }}
                            />
                          </div>
                          <div className="grid gap-1.5">
                            <Label htmlFor="pub-owui-base">{t("openwebui.baseModelLabel")}</Label>
                            {owuiBaseModels === null ? (
                              <BusyLine label={t("openwebui.loadingBaseModels")} />
                            ) : (
                              <Select
                                value={owuiBaseModelId}
                                onValueChange={(v) => {
                                  setOwuiBaseModelId(v ?? "");
                                  setAcknowledged(false);
                                }}
                              >
                                <SelectTrigger id="pub-owui-base">
                                  <SelectValue placeholder={t("openwebui.baseModelPlaceholder")}>
                                    {(v) =>
                                      owuiBaseModels.find((m) => m.id === v)?.name ?? String(v)
                                    }
                                  </SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                  {owuiBaseModels.map((m) => (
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
                          <Label htmlFor="pub-owui-model">{t("openwebui.modelLabel")}</Label>
                          {owuiModels === null ? (
                            <BusyLine label={t("openwebui.loadingModels")} />
                          ) : (
                            <Select
                              value={owuiModelId}
                              onValueChange={(v) => {
                                setOwuiModelId(v ?? "");
                                setAcknowledged(false);
                              }}
                            >
                              <SelectTrigger id="pub-owui-model">
                                <SelectValue placeholder={t("openwebui.modelPlaceholder")}>
                                  {(v) => owuiModels.find((m) => m.id === v)?.name ?? String(v)}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectContent>
                                {owuiModels.map((m) => (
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
              ) : null}

              {destination !== null ? (
                <div className="border-border-subtle bg-surface-2/60 grid gap-2 rounded-md border px-3.5 py-3">
                  <p className="text-muted-foreground text-[12.5px] leading-relaxed">
                    {t(`${vendorKey}.membershipNote`)}
                  </p>
                  <label className="flex items-start gap-2.5 text-[12.5px] leading-relaxed">
                    <Checkbox
                      checked={acknowledged}
                      onCheckedChange={(v) => setAcknowledged(v === true)}
                      className="mt-0.5"
                    />
                    {t(`${vendorKey}.acknowledgeLabel`)}
                  </label>
                </div>
              ) : null}
            </div>

            <DialogFooter>
              <Button onClick={publish} disabled={!ready || publishing}>
                {publishing ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                ) : (
                  <Send className="size-3.5" aria-hidden />
                )}
                {publishing ? tPub("publishing") : tPub("publishConfirm")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function BusyLine({ label }: { label: string }) {
  return (
    <span className="text-muted-foreground inline-flex items-center gap-2 text-[12.5px]">
      <Loader2 className="size-3.5 animate-spin" aria-hidden />
      {label}
    </span>
  );
}
