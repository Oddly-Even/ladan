"use client";

/**
 * Day-two publication controls on the service page: publish to Eneo (dialog
 * with destination pickers + the access acknowledgment), retry a failed
 * publication, and unpublish (teardown + revoke, confirmed). All of them call
 * the service-owned orchestration commands — the operator never assembles
 * grants or bindings by hand.
 */
import { useState } from "react";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { publishServiceChannelAction, retryServiceChannelAction } from "@/app/actions/services";
import {
  listProvisionableAssistantsAction,
  listProvisionableSpacesAction,
} from "@/app/actions/provisioning";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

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

export function PublishEneoDialog({
  slug,
  connections,
  variant = "default",
}: {
  slug: string;
  connections: { id: string; label: string }[];
  variant?: "default" | "link";
}) {
  const t = useTranslations("Services.builder.destination");
  const tPub = useTranslations("Services.detail.publication");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [connectionId, setConnectionId] = useState(
    connections.length === 1 ? (connections[0]?.id ?? "") : "",
  );
  const [spaces, setSpaces] = useState<{ id: string; name: string }[] | null>(null);
  const [spaceId, setSpaceId] = useState("");
  const [assistants, setAssistants] = useState<{ id: string; name: string }[] | null>(null);
  const [assistantId, setAssistantId] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [allowSpaceOnly, setAllowSpaceOnly] = useState(false);
  const [publishing, setPublishing] = useState(false);

  function fetchSpaces(forConnectionId: string) {
    listProvisionableSpacesAction(forConnectionId)
      .then((result) => {
        if (result.ok) {
          setSpaces(result.items);
        } else {
          setSpaces([]);
          toast.error(t("unreachable", { baseUrl: result.baseUrl }));
        }
      })
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
  }

  function selectConnection(next: string) {
    setConnectionId(next);
    setSpaces(null);
    setSpaceId("");
    setAssistants(null);
    setAssistantId("");
    setAcknowledged(false);
    setAllowSpaceOnly(false);
    if (next) fetchSpaces(next);
  }

  function selectSpace(next: string) {
    setSpaceId(next);
    setAssistants(null);
    setAssistantId("");
    setAcknowledged(false);
    setAllowSpaceOnly(false);
    if (!connectionId || !next) return;
    listProvisionableAssistantsAction(connectionId, next)
      .then((result) => {
        if (result.ok) {
          setAssistants(result.items);
        } else {
          setAssistants([]);
          toast.error(t("unreachable", { baseUrl: result.baseUrl }));
        }
      })
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next && connectionId && spaces === null) fetchSpaces(connectionId);
  }

  function publish() {
    if (!connectionId || !spaceId || !acknowledged || publishing) return;
    setPublishing(true);
    void (async () => {
      try {
        const spaceName = spaces?.find((s) => s.id === spaceId)?.name;
        const assistantName = assistants?.find((a) => a.id === assistantId)?.name;
        const detail = await publishServiceChannelAction(slug, {
          target: {
            type: "eneo",
            connectionId,
            space: { mode: "existing", spaceId },
            ...(assistantId ? { assistant: { mode: "existing", assistantId } } : {}),
          },
          presentation: {
            integrationLabel: "Eneo",
            destinationLabel: spaceName ?? spaceId,
            ...(assistantName ? { surfaceLabel: assistantName } : {}),
          },
          acknowledgeAccess: true,
          ...(allowSpaceOnly ? { allowTargetWithoutUserSurface: true } : {}),
        });
        const failed = detail.channels.find(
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
        <DialogHeader>
          <DialogTitle>{tPub("publishTitle")}</DialogTitle>
          <DialogDescription>{tPub("publishLede")}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="pub-connection">{t("connectionLabel")}</Label>
            <Select value={connectionId} onValueChange={(v) => selectConnection(v ?? "")}>
              <SelectTrigger id="pub-connection">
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

          {connectionId ? (
            <div className="grid gap-1.5">
              <Label htmlFor="pub-space">{t("spaceLabel")}</Label>
              {spaces === null ? (
                <span className="text-muted-foreground inline-flex items-center gap-2 text-[12.5px]">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  {t("loadingSpaces")}
                </span>
              ) : (
                <Select value={spaceId} onValueChange={(v) => selectSpace(v ?? "")}>
                  <SelectTrigger id="pub-space">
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

          {spaceId ? (
            <div className="grid gap-1.5">
              <Label htmlFor="pub-assistant">{t("assistantLabel")}</Label>
              {assistants === null ? (
                <span className="text-muted-foreground inline-flex items-center gap-2 text-[12.5px]">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  {t("loadingAssistants")}
                </span>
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
              <p className="text-muted-foreground text-[11.5px]">{t("assistantHint")}</p>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground w-fit text-[12px] underline underline-offset-4"
                onClick={() => {
                  setAllowSpaceOnly((value) => !value);
                  setAssistantId("");
                  setAcknowledged(false);
                }}
              >
                {allowSpaceOnly ? t("spaceOnlyDisable") : t("spaceOnlyEnable")}
              </button>
              {allowSpaceOnly ? (
                <p className="text-warning text-[12px] leading-relaxed">{t("spaceOnlyWarning")}</p>
              ) : null}
            </div>
          ) : null}

          {spaceId ? (
            <div className="border-border-subtle bg-surface-2/60 grid gap-2 rounded-md border px-3.5 py-3">
              <p className="text-muted-foreground text-[12.5px] leading-relaxed">
                {t("membershipNote")}
              </p>
              <label className="flex items-start gap-2.5 text-[12.5px] leading-relaxed">
                <Checkbox
                  checked={acknowledged}
                  onCheckedChange={(v) => setAcknowledged(v === true)}
                  className="mt-0.5"
                />
                {t("acknowledgeLabel")}
              </label>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            onClick={publish}
            disabled={
              !connectionId ||
              !spaceId ||
              (!assistantId && !allowSpaceOnly) ||
              !acknowledged ||
              publishing
            }
          >
            {publishing ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
            ) : (
              <Send className="size-3.5" aria-hidden />
            )}
            {publishing ? tPub("publishing") : tPub("publishConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
