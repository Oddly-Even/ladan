"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Sparkles } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { setApiKeyScopeAction } from "@/app/actions/api-keys";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import { useGoalFunnel } from "../../../_components/goal-funnel/goal-funnel-context";
import { ScopeFields, SurfacesField, type CollectionOption } from "../../_components/scope-fields";
import {
  EndUserAccessCard,
  type AccessBindingRow,
  type AccessFormState,
} from "../../_components/end-user-access-card";

/**
 * The grant's access configuration — scope (surfaces/collections/capabilities)
 * plus the end-user ABAC bindings (collection narrowing per verified identity on
 * oauth-mode endpoints). One atomic Save persists all of it via
 * `setApiKeyScopeAction`, so scope and the end-user plane stay one tab with one
 * button. Rotate/revoke/delete live separately in `ApiKeyManageActions`.
 */
export function ApiKeyAccessEditor({
  apiKeyId,
  grantName,
  surfaces: initialSurfaces,
  collectionIds: initialCollectionIds,
  capabilities: initialCapabilities,
  unmappedUserAccess: initialUnmappedUserAccess,
  bindings: initialBindings,
  collectionTagOptions,
  collections,
  reachableCapabilities,
  reachableEndpoints,
  completionModels,
  defaultCompletionModelId,
  backingOAuthEndpoints,
  revoked,
}: {
  apiKeyId: string;
  grantName: string;
  surfaces: ApiKeySurface[];
  collectionIds: string[];
  capabilities: Capability[] | null;
  unmappedUserAccess: "none" | "ceiling";
  bindings: AccessBindingRow[];
  collectionTagOptions: { key: string; label: string }[];
  collections: CollectionOption[];
  /** Capabilities a reachable endpoint actually exposes a tool for — drives the "no endpoint exposes this" warning in the picker. */
  reachableCapabilities: Capability[];
  /** Endpoints this grant reaches — when exactly one, the warning offers an inline "enable on it" action. */
  reachableEndpoints: { slug: string; name: string }[];
  /** Completion models for the inline file-upload enable action's chat-model picker. */
  completionModels: { id: string; name: string; providerLabel: string }[];
  defaultCompletionModelId?: string;
  /** Oauth-mode endpoints that use this grant as their backing scope (drives the dormancy hint). */
  backingOAuthEndpoints: { slug: string; name: string }[];
  revoked: boolean;
}) {
  const t = useTranslations("ApiKeys.detail");
  const tToast = useTranslations("ApiKeys.toast");
  const tErr = useTranslations("ApiKeys.errors");
  const router = useRouter();
  const funnel = useGoalFunnel();

  const [surfaces, setSurfaces] = useState<Set<ApiKeySurface>>(new Set(initialSurfaces));
  const [selectedCollections, setSelectedCollections] = useState<Set<string>>(
    new Set(initialCollectionIds),
  );
  const [selectedCapabilities, setSelectedCapabilities] = useState<Set<Capability>>(
    new Set(initialCapabilities ?? []),
  );
  const [access, setAccess] = useState<AccessFormState>({
    unmappedUserAccess: initialUnmappedUserAccess,
    bindings: initialBindings,
  });
  const [savingScope, setSavingScope] = useState(false);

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

  async function onSaveScope() {
    if (surfaces.size === 0) {
      toast.error(tErr("surfacesRequired"));
      return;
    }
    setSavingScope(true);
    const collections = selectedCollections.size > 0 ? [...selectedCollections] : undefined;
    const capabilities = selectedCapabilities.size > 0 ? [...selectedCapabilities] : undefined;
    // End-user plane: ABAC bindings + unmapped fallback. Sent on every save
    // (full replace) so clearing the bindings works.
    const bindings = access.bindings.filter((b) => b.claimValue.trim().length > 0 && b.tagKey);
    try {
      await setApiKeyScopeAction(apiKeyId, {
        surfaces: [...surfaces],
        collections,
        capabilities,
        bindings,
        unmappedUserAccess: access.unmappedUserAccess,
      });
      toast.success(tToast("scopeSaved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
    } finally {
      setSavingScope(false);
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
          <SurfacesField surfaces={surfaces} onChange={setSurfaces} />

          <ScopeFields
            collections={collections}
            selectedCollections={selectedCollections}
            onToggleCollection={toggleCollection}
            selectedCapabilities={selectedCapabilities}
            onToggleCapability={toggleCapability}
            reachableCapabilities={new Set(reachableCapabilities)}
            reachableEndpoints={reachableEndpoints}
            completionModels={completionModels}
            defaultCompletionModelId={defaultCompletionModelId}
          />

          {funnel.canUse && !revoked ? (
            <div className="border-border flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed p-3">
              <p className="text-muted-foreground text-xs">{t("buildSpaceHint")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => funnel.open({ grantId: apiKeyId, grantName })}
              >
                <Sparkles className="size-4" />
                {t("buildSpaceButton")}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <EndUserAccessCard
        value={access}
        onChange={setAccess}
        collectionTagOptions={collectionTagOptions}
        backingOAuthEndpoints={backingOAuthEndpoints}
        disabled={revoked}
      />

      <div className="flex justify-end">
        <Button onClick={onSaveScope} disabled={savingScope}>
          {savingScope ? t("savingScope") : t("saveScopeButton")}
        </Button>
      </div>
    </div>
  );
}
