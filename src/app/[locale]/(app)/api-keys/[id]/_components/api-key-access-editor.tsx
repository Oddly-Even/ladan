"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { setApiKeyAccessMappingAction, setApiKeyScopeAction } from "@/app/actions/api-keys";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceOwnerNotice } from "../../../_components/service-refs";
import { ScopeFields, SurfacesField, type CollectionOption } from "../../_components/scope-fields";
import {
  KnowledgeSliceField,
  type KnowledgeSliceOption,
} from "../../_components/knowledge-slice-field";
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
 *
 * SERVICE-OWNED grants swap the scope card for the owner notice — the service
 * declares collections/capabilities/surfaces — while the end-user (ABAC) plane
 * stays editable and saves through the mapping-only action.
 */
export function ApiKeyAccessEditor({
  apiKeyId,
  surfaces: initialSurfaces,
  collectionIds: initialCollectionIds,
  capabilities: initialCapabilities,
  unmappedUserAccess: initialUnmappedUserAccess,
  bindings: initialBindings,
  collectionTagOptions,
  collections,
  knowledgeTags: initialKnowledgeTags,
  knowledgeTagOptions,
  reachableCapabilities,
  reachableEndpoints,
  completionModels,
  defaultCompletionModelId,
  backingOAuthEndpoints,
  revoked,
  service = null,
}: {
  apiKeyId: string;
  surfaces: ApiKeySurface[];
  collectionIds: string[];
  capabilities: Capability[] | null;
  unmappedUserAccess: "none" | "ceiling";
  bindings: AccessBindingRow[];
  collectionTagOptions: { key: string; label: string }[];
  collections: CollectionOption[];
  /** The grant's content-tag slice (avgränsning); null = whole corpus. */
  knowledgeTags: string[] | null;
  /** Approved vocabulary options for the slice picker. */
  knowledgeTagOptions: KnowledgeSliceOption[];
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
  /** Owning service — locks the scope axes and reroutes Save to the ABAC-only action. */
  service?: ServiceRef | null;
}) {
  const t = useTranslations("ApiKeys.detail");
  const tToast = useTranslations("ApiKeys.toast");
  const tErr = useTranslations("ApiKeys.errors");
  const router = useRouter();

  const [surfaces, setSurfaces] = useState<Set<ApiKeySurface>>(new Set(initialSurfaces));
  const [selectedCollections, setSelectedCollections] = useState<Set<string>>(
    new Set(initialCollectionIds),
  );
  const [selectedCapabilities, setSelectedCapabilities] = useState<Set<Capability>>(
    new Set(initialCapabilities ?? []),
  );
  const [knowledgeSlice, setKnowledgeSlice] = useState<Set<string>>(
    new Set(initialKnowledgeTags ?? []),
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
    // End-user plane: ABAC bindings + unmapped fallback. Sent on every save
    // (full replace) so clearing the bindings works.
    const bindings = access.bindings.filter((b) => b.claimValue.trim().length > 0 && b.tagKey);
    if (service) {
      // Scope axes are the service's declaration — only the ABAC plane saves.
      setSavingScope(true);
      try {
        await setApiKeyAccessMappingAction(apiKeyId, {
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
      return;
    }
    if (surfaces.size === 0) {
      toast.error(tErr("surfacesRequired"));
      return;
    }
    setSavingScope(true);
    const collections = selectedCollections.size > 0 ? [...selectedCollections] : undefined;
    const capabilities = selectedCapabilities.size > 0 ? [...selectedCapabilities] : undefined;
    try {
      await setApiKeyScopeAction(apiKeyId, {
        surfaces: [...surfaces],
        collections,
        capabilities,
        knowledgeTags: knowledgeSlice.size > 0 ? [...knowledgeSlice] : null,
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
      {service ? (
        <ServiceOwnerNotice service={service} anchor="knowledge" />
      ) : (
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

            <KnowledgeSliceField
              options={knowledgeTagOptions}
              selected={knowledgeSlice}
              onChange={setKnowledgeSlice}
              // Preview over the picked collections; an empty picker means the
              // grant is unrestricted, so the count spans the whole deployment.
              collectionIds={selectedCollections.size > 0 ? [...selectedCollections] : null}
              disabled={revoked}
            />
          </CardContent>
        </Card>
      )}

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
