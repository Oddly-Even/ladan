"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Link2, Link2Off, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { ConfirmDialog, FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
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
  pairOpenWebUiConnectionAction,
  unpairOpenWebUiConnectionAction,
  updateOpenWebUiProvisioningAction,
} from "@/app/actions/openwebui";

export type PairableServer = { id: string; name: string; slug: string };

/** Which optional extras a paired connection currently has, for initial manage state. */
export type PairedExtras = {
  prompts: boolean;
  assistant: boolean;
  banner: boolean;
  /** The banner text currently stored, so Manage prefills it instead of clobbering. */
  bannerText: string;
};

type BaseModel = { id: string; name: string };

/**
 * The three optional-extras controls (curated prompts, turnkey assistant + base
 * model, announcement banner). Shared by the pair dialog and the post-pairing
 * "manage extras" dialog so the two never drift.
 */
function ExtrasFields({
  t,
  prompts,
  onPromptsChange,
  assistant,
  onAssistantToggle,
  baseModelId,
  onBaseModelChange,
  baseModels,
  loadingModels,
  banner,
  onBannerChange,
  bannerText,
  onBannerTextChange,
}: {
  t: (key: string) => string;
  prompts: boolean;
  onPromptsChange: (on: boolean) => void;
  assistant: boolean;
  onAssistantToggle: (on: boolean) => void;
  baseModelId: string;
  onBaseModelChange: (id: string) => void;
  baseModels: BaseModel[];
  loadingModels: boolean;
  banner: boolean;
  onBannerChange: (on: boolean) => void;
  bannerText: string;
  onBannerTextChange: (text: string) => void;
}) {
  return (
    <div className="grid gap-2">
      <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
        <Checkbox checked={prompts} onCheckedChange={(c) => onPromptsChange(c === true)} />
        <span>
          <span className="font-medium">{t("promptsLabel")}</span>
          <span className="text-muted-foreground block text-xs">{t("promptsHelp")}</span>
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
        <Checkbox checked={assistant} onCheckedChange={(c) => onAssistantToggle(c === true)} />
        <span>
          <span className="font-medium">{t("assistantLabel")}</span>
          <span className="text-muted-foreground block text-xs">{t("assistantHelp")}</span>
        </span>
      </label>
      {assistant && (
        <div className="grid gap-1.5 pl-7">
          <Label htmlFor="base-model">{t("baseModelLabel")}</Label>
          <Select
            value={baseModelId}
            onValueChange={(v) => onBaseModelChange(v ?? "")}
            disabled={loadingModels}
          >
            <SelectTrigger id="base-model" className="w-full min-w-0 overflow-hidden">
              <SelectValue
                placeholder={loadingModels ? t("baseModelLoading") : t("baseModelPlaceholder")}
              >
                {(value: unknown) =>
                  baseModels.find((m) => m.id === value)?.name ??
                  (loadingModels ? t("baseModelLoading") : t("baseModelPlaceholder"))
                }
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
        </div>
      )}
      <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
        <Checkbox checked={banner} onCheckedChange={(c) => onBannerChange(c === true)} />
        <span>
          <span className="font-medium">{t("bannerLabel")}</span>
          <span className="text-muted-foreground block text-xs">{t("bannerHelp")}</span>
        </span>
      </label>
      {banner && (
        <div className="grid gap-1.5 pl-7">
          <Label>{t("bannerTextLabel")}</Label>
          <Textarea
            value={bannerText}
            onChange={(e) => onBannerTextChange(e.target.value)}
            placeholder={t("bannerTextPlaceholder")}
            rows={2}
          />
        </div>
      )}
    </div>
  );
}

/**
 * One-click pairing of an OpenWebUI connection: pick which MCP servers to expose
 * and Ladan auto-configures OpenWebUI (callback key + tool servers + bridge),
 * plus optional extras (knowledge slash-commands, a turnkey assistant, a banner).
 * When already paired, shows a status badge, a Manage-extras action that toggles
 * those extras without re-pairing, and an Unpair action.
 */
export function PairConnectionButton({
  connectionId,
  paired,
  pairedCount,
  servers,
  pairedExtras,
  defaultBannerText,
  unreachableCount = 0,
}: {
  connectionId: string;
  paired: boolean;
  pairedCount: number;
  servers: PairableServer[];
  pairedExtras?: PairedExtras;
  /** Org-derived banner text, prefilled into the editable textarea when enabling. */
  defaultBannerText: string;
  /** Tool servers OpenWebUI couldn't reach at last pair → drives the warning badge. */
  unreachableCount?: number;
}) {
  const t = useTranslations("OpenWebUI.pair");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [provisionPrompts, setProvisionPrompts] = useState(true);
  const [provisionAssistant, setProvisionAssistant] = useState(false);
  const [baseModelId, setBaseModelId] = useState("");
  const [baseModels, setBaseModels] = useState<BaseModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [provisionBanner, setProvisionBanner] = useState(false);
  const [bannerText, setBannerText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmingUnpair, setConfirmingUnpair] = useState(false);
  const [unpairing, startTransition] = useTransition();

  function toggle(id: string, on: boolean) {
    setSelected((prev) => (on ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  }

  // Lazily fetch the OpenWebUI base models the first time the assistant option
  // is enabled — it needs a live call to the connection's admin API.
  async function ensureBaseModels() {
    if (baseModels.length > 0 || loadingModels) return;
    setLoadingModels(true);
    try {
      setBaseModels(await listOpenWebUiBaseModelsAction(connectionId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("baseModelLoadFailed"));
    } finally {
      setLoadingModels(false);
    }
  }

  function onToggleAssistant(on: boolean) {
    setProvisionAssistant(on);
    if (on) void ensureBaseModels();
  }

  // Prefill the (editable) banner text with the org-derived default when the
  // operator turns the banner on and hasn't typed anything yet.
  function onToggleBanner(on: boolean) {
    setProvisionBanner(on);
    if (on && !bannerText.trim()) setBannerText(defaultBannerText);
  }

  function openPair() {
    setSelected([]);
    setProvisionPrompts(true);
    setProvisionAssistant(false);
    setBaseModelId("");
    setProvisionBanner(false);
    setBannerText("");
    setOpen(true);
  }

  function openManage() {
    setProvisionPrompts(pairedExtras?.prompts ?? false);
    setProvisionAssistant(pairedExtras?.assistant ?? false);
    setBaseModelId("");
    setProvisionBanner(pairedExtras?.banner ?? false);
    // Prefill the stored banner text (so it's visible + editable, not clobbered).
    setBannerText(pairedExtras?.bannerText || (pairedExtras?.banner ? defaultBannerText : ""));
    setManageOpen(true);
    if (pairedExtras?.assistant) void ensureBaseModels();
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await pairOpenWebUiConnectionAction(connectionId, {
        exposedServerIds: selected,
        provisionPrompts,
        ...(provisionAssistant && baseModelId ? { assistantBaseModelId: baseModelId } : {}),
        provisionBanner,
        ...(provisionBanner && bannerText.trim() ? { bannerText: bannerText.trim() } : {}),
      });
      // Localized in the UI: the action's `notice` is English for MCP callers.
      const warnings: string[] = [];
      if (res.unreachableToolServers.length > 0) warnings.push(t("unreachableHelp"));
      if (res.assistantFailed) warnings.push(t("assistantFailedHelp"));
      if (warnings.length > 0) {
        toast.warning(t("toastPairedWarn"), { description: warnings.join(" "), duration: 12_000 });
      } else {
        toast.success(t("toastPaired"), { description: t("notice") });
      }
      setOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  async function onManageSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await updateOpenWebUiProvisioningAction(connectionId, {
        provisionPrompts,
        assistantEnabled: provisionAssistant,
        ...(provisionAssistant && baseModelId ? { assistantBaseModelId: baseModelId } : {}),
        provisionBanner,
        ...(provisionBanner && bannerText.trim() ? { bannerText: bannerText.trim() } : {}),
      });
      if (res.assistantFailed) {
        toast.warning(t("toastExtrasSaved"), {
          description: t("assistantFailedHelp"),
          duration: 12_000,
        });
      } else {
        toast.success(t("toastExtrasSaved"));
      }
      setManageOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  function onUnpair() {
    startTransition(async () => {
      try {
        await unpairOpenWebUiConnectionAction(connectionId);
        toast.success(t("toastUnpaired"));
        setConfirmingUnpair(false);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastFailed"));
      }
    });
  }

  // Enabling the assistant from scratch needs a base model; keeping an already-on
  // one (manage) without picking a new model is allowed (the existing preset stays).
  const assistantNeedsBaseModel =
    provisionAssistant && !baseModelId && !(manageOpen && pairedExtras?.assistant);

  const extras = (
    <ExtrasFields
      t={t}
      prompts={provisionPrompts}
      onPromptsChange={setProvisionPrompts}
      assistant={provisionAssistant}
      onAssistantToggle={onToggleAssistant}
      baseModelId={baseModelId}
      onBaseModelChange={setBaseModelId}
      baseModels={baseModels}
      loadingModels={loadingModels}
      banner={provisionBanner}
      onBannerChange={onToggleBanner}
      bannerText={bannerText}
      onBannerTextChange={setBannerText}
    />
  );

  if (paired) {
    return (
      <div className="flex items-center gap-2">
        <Badge variant="soft" className="gap-1">
          <Link2 className="size-3" />
          {t("pairedBadge", { count: pairedCount })}
        </Badge>
        {unreachableCount > 0 ? (
          <Badge variant="warning" className="gap-1" title={t("unreachableHelp")}>
            <TriangleAlert className="size-3" />
            {t("unreachableBadge", { count: unreachableCount })}
          </Badge>
        ) : null}
        <Button type="button" variant="ghost" size="sm" onClick={openManage}>
          <SlidersHorizontal className="size-4" />
          {t("manageButton")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingUnpair(true)}>
          <Link2Off className="size-4" />
          {t("unpairButton")}
        </Button>
        <FormDialog
          open={manageOpen}
          onOpenChange={setManageOpen}
          title={t("manageTitle")}
          description={t("manageDescription")}
          onSubmit={onManageSubmit}
          submitLabel={submitting ? t("saving") : t("saveButton")}
          submitting={submitting}
          submitDisabled={assistantNeedsBaseModel}
        >
          {extras}
        </FormDialog>
        <ConfirmDialog
          open={confirmingUnpair}
          onOpenChange={setConfirmingUnpair}
          title={t("unpairTitle")}
          description={t("unpairConfirm")}
          confirmLabel={t("unpairButton")}
          onConfirm={onUnpair}
          pending={unpairing}
          destructive
        />
      </div>
    );
  }

  return (
    <>
      <Button size="sm" variant="outline" onClick={openPair} disabled={servers.length === 0}>
        <Link2 className="size-4" />
        {t("button")}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t("title")}
        description={t("description")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("pairing") : t("pairButton")}
        submitting={submitting}
        submitDisabled={selected.length === 0 || assistantNeedsBaseModel}
      >
        <div className="grid gap-2">
          <Label>{t("serversLabel")}</Label>
          <div className="grid gap-1.5">
            {servers.map((s) => (
              <label
                key={s.id}
                className="border-border hover:bg-surface-sunken flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-[13px]"
              >
                <Checkbox
                  checked={selected.includes(s.id)}
                  onCheckedChange={(checked) => toggle(s.id, checked === true)}
                />
                <span className="font-medium">{s.name}</span>
                <Badge variant="soft" className="ml-auto font-mono text-[10px]">
                  /mcp/{s.slug}
                </Badge>
              </label>
            ))}
          </div>
          <p className="text-muted-foreground text-xs">{t("serversHelp")}</p>
        </div>
        {extras}
      </FormDialog>
    </>
  );
}
