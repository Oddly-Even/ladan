"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DangerZone, DangerZoneRow } from "@/components/danger-zone";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import {
  deleteApiKeyAction,
  revokeApiKeyAction,
  rotateApiKeyAction,
  setApiKeyScopeAction,
} from "@/app/actions/api-keys";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import {
  ScopeFields,
  type CollectionOption,
  type ToolExposure,
} from "../../_components/scope-fields";
import { SelectableList, type SelectableItem } from "@/components/ui/selectable-list";

type ServerOption = { id: string; slug: string; name: string };

export function ApiKeyDetailEditor({
  apiKeyId,
  scopeKind: initialScopeKind,
  mcpServerIds: initialMcpServerIds,
  apiAccess: initialApiAccess,
  collectionIds: initialCollectionIds,
  capabilities: initialCapabilities,
  toolExposure: initialToolExposure,
  servers,
  collections,
  revoked,
}: {
  apiKeyId: string;
  scopeKind: "all" | "restricted";
  mcpServerIds: string[];
  apiAccess: boolean;
  collectionIds: string[];
  capabilities: Capability[] | null;
  toolExposure: ToolExposure;
  servers: ServerOption[];
  collections: CollectionOption[];
  revoked: boolean;
}) {
  const t = useTranslations("ApiKeys.detail");
  const tToast = useTranslations("ApiKeys.toast");
  const tErr = useTranslations("ApiKeys.errors");
  const tnd = useTranslations("ApiKeys.newDialog");
  const tw = useTranslations("ApiKeys.wizard");
  const tList = useTranslations("ApiKeys.list");
  const router = useRouter();

  const [scopeKind, setScopeKind] = useState<"all" | "restricted">(initialScopeKind);
  // Endpoint scope is a power-user lockdown — tuck it behind Advanced like the
  // create wizard. Open by default when the grant is already restricted so its
  // existing endpoint config is never hidden.
  const [advancedOpen, setAdvancedOpen] = useState(initialScopeKind === "restricted");
  const [selected, setSelected] = useState<Set<string>>(new Set(initialMcpServerIds));
  const [selectedCollections, setSelectedCollections] = useState<Set<string>>(
    new Set(initialCollectionIds),
  );
  const [selectedCapabilities, setSelectedCapabilities] = useState<Set<Capability>>(
    new Set(initialCapabilities ?? []),
  );
  const [apiAccess, setApiAccess] = useState(initialApiAccess);
  const [toolExposure, setToolExposure] = useState<ToolExposure>(initialToolExposure);
  const [savingScope, setSavingScope] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  function toggleServer(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleCollection(id: string) {
    setSelectedCollections((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleCapability(cap: Capability) {
    setSelectedCapabilities((prev) => {
      const next = new Set(prev);
      if (next.has(cap)) next.delete(cap);
      else next.add(cap);
      return next;
    });
  }

  const serverItems: SelectableItem[] = servers.map((s) => ({
    id: s.id,
    label: s.name,
    sublabel: s.slug,
  }));

  async function onSaveScope() {
    if (scopeKind === "restricted" && selected.size === 0) {
      toast.error(tErr("scopeRequired"));
      return;
    }
    setSavingScope(true);
    const collections = selectedCollections.size > 0 ? [...selectedCollections] : undefined;
    const capabilities = selectedCapabilities.size > 0 ? [...selectedCapabilities] : undefined;
    try {
      await setApiKeyScopeAction(
        apiKeyId,
        scopeKind === "restricted"
          ? {
              scopeKind: "restricted",
              mcpServerIds: [...selected],
              apiAccess,
              collections,
              capabilities,
              toolExposure,
            }
          : { scopeKind: "all", apiAccess, collections, capabilities, toolExposure },
      );
      toast.success(tToast("scopeSaved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
    } finally {
      setSavingScope(false);
    }
  }

  async function onRotate() {
    setRotating(true);
    try {
      const rotated = await rotateApiKeyAction(apiKeyId);
      window.sessionStorage.setItem(`api-key-bearer:${apiKeyId}`, rotated.cleartext);
      toast.success(tToast("rotated"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("rotateFailed"));
    } finally {
      setRotating(false);
      setConfirmRotate(false);
    }
  }

  async function onRevoke() {
    setRevoking(true);
    try {
      await revokeApiKeyAction(apiKeyId);
      toast.success(tToast("revoked"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("revokeFailed"));
    } finally {
      setRevoking(false);
      setConfirmRevoke(false);
    }
  }

  async function onDelete() {
    setDeleting(true);
    try {
      await deleteApiKeyAction(apiKeyId);
      toast.success(tToast("deleted"));
      router.push("/api-keys");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("scopeSectionTitle")}</CardTitle>
          <CardDescription>{t("scopeSectionSubtitle")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <ScopeFields
            collections={collections}
            selectedCollections={selectedCollections}
            onToggleCollection={toggleCollection}
            selectedCapabilities={selectedCapabilities}
            onToggleCapability={toggleCapability}
            toolExposure={toolExposure}
            onToolExposureChange={setToolExposure}
          />

          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              checked={apiAccess}
              onCheckedChange={(checked) => setApiAccess(!!checked)}
              className="mt-0.5"
            />
            <div className="grid gap-0.5">
              <span className="font-medium">{t("apiAccessLabel")}</span>
              <span className="text-muted-foreground text-[11px]">{t("apiAccessHelp")}</span>
            </div>
          </label>

          {/* Endpoint (server) lockdown behind Advanced — matches the create
              wizard so the mental model is the same in both surfaces. */}
          <Collapsible
            open={advancedOpen}
            onOpenChange={setAdvancedOpen}
            className="border-border-subtle rounded-lg border"
          >
            <CollapsibleTrigger
              render={
                <button
                  type="button"
                  className="group hover:bg-muted/40 flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left"
                >
                  <ChevronRight
                    className="text-muted-foreground size-4 shrink-0 transition-transform group-data-[panel-open]:rotate-90"
                    aria-hidden
                  />
                  <span className="flex-1 text-sm font-medium">{tw("advanced")}</span>
                  <Badge variant="soft" className="font-mono text-[10px]">
                    {scopeKind === "all"
                      ? tList("scopeAll")
                      : tList("scopeRestrictedCount", { count: selected.size })}
                  </Badge>
                </button>
              }
            />
            <CollapsibleContent>
              <div className="border-border-subtle grid gap-2 border-t p-3">
                <p className="text-muted-foreground text-[11px]">{tw("advancedHint")}</p>
                <RadioGroup
                  value={scopeKind}
                  onValueChange={(v) => setScopeKind(v as "all" | "restricted")}
                >
                  <RadioGroupCard
                    value="all"
                    title={tnd("scopeAll")}
                    description={tnd("scopeAllHelp")}
                  />
                  <RadioGroupCard
                    value="restricted"
                    title={tnd("scopeRestricted")}
                    description={tnd("scopeRestrictedHelp")}
                  />
                </RadioGroup>
                {scopeKind === "restricted" ? (
                  <SelectableList
                    items={serverItems}
                    selected={selected}
                    onToggle={toggleServer}
                    searchPlaceholder={tw("serverSearchPlaceholder")}
                    emptyText={tnd("noServersAvailable")}
                    noMatchText={tw("noServerMatch")}
                    countLabel={(n) => tw("serversSelected", { count: n })}
                  />
                ) : null}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </CardContent>
        <CardFooter className="justify-end">
          <Button onClick={onSaveScope} disabled={savingScope}>
            {savingScope ? t("savingScope") : t("saveScopeButton")}
          </Button>
        </CardFooter>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("rotateSectionTitle")}</CardTitle>
          <CardDescription>{t("rotateSubtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            variant="outline"
            onClick={() => setConfirmRotate(true)}
            disabled={rotating || revoked}
          >
            {rotating ? t("rotating") : t("rotateButton")}
          </Button>
        </CardContent>
      </Card>

      <DangerZone title={t("dangerZoneTitle")} description={t("dangerZoneSubtitle")}>
        <DangerZoneRow
          title={t("revokeSectionTitle")}
          description={t("revokeSubtitle")}
          action={
            revoked ? (
              <span className="text-muted-foreground text-[12px]">{t("revokedAlready")}</span>
            ) : (
              <Button variant="outline" onClick={() => setConfirmRevoke(true)} disabled={revoking}>
                {revoking ? t("revoking") : t("revokeButton")}
              </Button>
            )
          }
        />
        <DangerZoneRow
          title={t("deleteSectionTitle")}
          description={t("deleteSubtitle")}
          action={
            <Button
              variant="destructive"
              onClick={() => setConfirmDelete(true)}
              disabled={deleting}
            >
              {deleting ? t("deleting") : t("deleteButton")}
            </Button>
          }
        />
      </DangerZone>

      <ConfirmDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title={t("rotateSectionTitle")}
        description={t("rotateConfirm")}
        pending={rotating}
        confirmLabel={rotating ? t("rotating") : t("rotateButton")}
        onConfirm={onRotate}
      />
      <ConfirmDialog
        open={confirmRevoke}
        onOpenChange={setConfirmRevoke}
        title={t("revokeSectionTitle")}
        description={t("revokeConfirm")}
        destructive
        pending={revoking}
        confirmLabel={revoking ? t("revoking") : t("revokeButton")}
        onConfirm={onRevoke}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("deleteSectionTitle")}
        description={t("deleteConfirm")}
        destructive
        pending={deleting}
        confirmLabel={deleting ? t("deleting") : t("deleteButton")}
        onConfirm={onDelete}
      />
    </div>
  );
}
