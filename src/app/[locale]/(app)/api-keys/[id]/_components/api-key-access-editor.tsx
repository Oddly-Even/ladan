"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { setApiKeyScopeAction } from "@/app/actions/api-keys";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import type { UserPolicy } from "@/lib/auth/identity/policy";
import {
  chatModelRelevant,
  ScopeFields,
  SurfacesField,
  transcriptionModelRelevant,
  type CollectionOption,
  type ToolExposure,
} from "../../_components/scope-fields";
import type { ModelSelectOption } from "@/app/[locale]/(app)/mcp-servers/_components/model-select";
import {
  EndUserAccessCard,
  joinList,
  splitList,
  type AccessBindingRow,
  type AccessFormState,
} from "../../_components/end-user-access-card";

/**
 * The grant's access configuration — scope (surfaces/collections/capabilities/
 * exposure) plus the end-user identity & access policy and ABAC bindings. One
 * atomic Save persists all of it via `setApiKeyScopeAction`, so scope and the
 * end-user plane stay one tab with one button. Rotate/revoke/delete live
 * separately in `ApiKeyManageActions` (the Settings tab).
 */
export function ApiKeyAccessEditor({
  apiKeyId,
  surfaces: initialSurfaces,
  collectionIds: initialCollectionIds,
  capabilities: initialCapabilities,
  toolExposure: initialToolExposure,
  userPolicy: initialUserPolicy,
  unmappedUserAccess: initialUnmappedUserAccess,
  bindings: initialBindings,
  completionModelId: initialCompletionModelId,
  transcriptionModelId: initialTranscriptionModelId,
  completionModels,
  transcriptionModels,
  collectionTagOptions,
  collections,
  revoked,
}: {
  apiKeyId: string;
  surfaces: ApiKeySurface[];
  collectionIds: string[];
  capabilities: Capability[] | null;
  toolExposure: ToolExposure;
  userPolicy: UserPolicy;
  unmappedUserAccess: "none" | "ceiling";
  bindings: AccessBindingRow[];
  completionModelId: string | null;
  transcriptionModelId: string | null;
  completionModels: ModelSelectOption[];
  transcriptionModels: ModelSelectOption[];
  collectionTagOptions: { key: string; label: string }[];
  collections: CollectionOption[];
  revoked: boolean;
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
  const [toolExposure, setToolExposure] = useState<ToolExposure>(initialToolExposure);
  const [completionModelId, setCompletionModelId] = useState(initialCompletionModelId ?? "");
  const [transcriptionModelId, setTranscriptionModelId] = useState(
    initialTranscriptionModelId ?? "",
  );
  const [access, setAccess] = useState<AccessFormState>({
    trustForwardedUser: initialUserPolicy.trustForwardedUser,
    forwardedHeaderProfile: initialUserPolicy.forwardedHeaderProfile,
    requireUser: initialUserPolicy.requireUser,
    // api-key grants can never reach 'verified'; clamp the seed to 'asserted'.
    minAssurance:
      initialUserPolicy.minAssurance === "verified" ? "asserted" : initialUserPolicy.minAssurance,
    userAllowEmails: joinList(initialUserPolicy.allowEmails),
    userAllowDomains: joinList(initialUserPolicy.allowDomains),
    userDenyEmails: joinList(initialUserPolicy.denyEmails),
    allowedTenants: joinList(initialUserPolicy.allowedTenants),
    ipAllowCidrs: joinList(initialUserPolicy.ipAllowCidrs),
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
    // End-user plane: serialize the form to the command's userPolicy + bindings
    // shape. Sent on every save (full replace) so clearing a field works.
    const userPolicy = {
      trustForwardedUser: access.trustForwardedUser,
      forwardedHeaderProfile: access.trustForwardedUser ? access.forwardedHeaderProfile : null,
      requireUser: access.requireUser,
      minAssurance: access.minAssurance,
      userAllowEmails: splitList(access.userAllowEmails),
      userAllowDomains: splitList(access.userAllowDomains),
      userDenyEmails: splitList(access.userDenyEmails),
      allowedTenants: splitList(access.allowedTenants),
      ipAllowCidrs: splitList(access.ipAllowCidrs),
      unmappedUserAccess: access.unmappedUserAccess,
    };
    const bindings = access.bindings.filter((b) => b.claimValue.trim().length > 0 && b.tagKey);
    try {
      await setApiKeyScopeAction(apiKeyId, {
        surfaces: [...surfaces],
        collections,
        capabilities,
        toolExposure,
        // Full replace: "" ⇒ null clears back to the deployment default. A
        // picker hidden by the capability selection clears too — a hidden
        // axis must never pin a model invisibly.
        completionModelId: chatModelRelevant(selectedCapabilities)
          ? completionModelId || null
          : null,
        transcriptionModelId: transcriptionModelRelevant(selectedCapabilities)
          ? transcriptionModelId || null
          : null,
        userPolicy,
        bindings,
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
            toolExposure={toolExposure}
            onToolExposureChange={setToolExposure}
            modelOverrides={{
              completionModels,
              transcriptionModels,
              completionModelId,
              transcriptionModelId,
              onCompletionModelChange: setCompletionModelId,
              onTranscriptionModelChange: setTranscriptionModelId,
            }}
          />
        </CardContent>
      </Card>

      <EndUserAccessCard
        value={access}
        onChange={setAccess}
        collectionTagOptions={collectionTagOptions}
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
