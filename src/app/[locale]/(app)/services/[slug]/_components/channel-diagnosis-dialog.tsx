"use client";

/**
 * "Felsök åtkomst" — the channel diagnosis surface over
 * `diagnose_service_channel`. Three questions in one dialog: what does this
 * channel's ceiling actually reach (resolved exactly as the wire resolves
 * it), what would a given end-user's role/group claims narrow it to (ABAC
 * simulator), and which channel does a presented bearer belong to (the
 * runtime endpoint deliberately answers `invalid_token` for wrong-channel
 * bearers, so this console view is where that distinction becomes visible).
 */
import { useEffect, useState } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { diagnoseServiceChannelAction } from "@/app/actions/services";

type Diagnosis = {
  channel: { label: string; mode: string; credentialMode: string; revoked: boolean };
  surfaces: string[];
  capabilities: string[] | null;
  knowledgeTags: string[] | null;
  abacActive: boolean;
  unmappedUserAccess: string;
  collections: {
    collectionId: string;
    name: string;
    reachable: boolean;
    reason: "ok" | "abacNarrowed" | "clampedEmpty";
  }[];
  probe?: { recognised: boolean; thisChannel: boolean; serviceSlug: string | null };
};

function splitClaims(raw: string): string[] {
  return raw
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

export function ChannelDiagnosisDialog({
  slug,
  apiKeyId,
  open,
  onOpenChange,
}: {
  slug: string;
  apiKeyId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("Services.detail.diagnosis");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("lede")}</DialogDescription>
        </DialogHeader>
        {/* Mount-gated body: every open starts from fresh state, so a stale
            simulation never masquerades as the machine-to-machine view. */}
        {open ? <DiagnosisBody slug={slug} apiKeyId={apiKeyId} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function DiagnosisBody({ slug, apiKeyId }: { slug: string; apiKeyId: string }) {
  const t = useTranslations("Services.detail.diagnosis");
  const [result, setResult] = useState<Diagnosis | null>(null);
  const [roles, setRoles] = useState("");
  const [groups, setGroups] = useState("");
  const [probe, setProbe] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(input: Record<string, unknown>) {
    setBusy(true);
    try {
      setResult((await diagnoseServiceChannelAction(slug, { apiKeyId, ...input })) as Diagnosis);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // The initial machine-to-machine baseline, once per mount (the dialog
  // mount-gates this body, so open = mount). All setState happens in the
  // async continuation, never synchronously in the effect body.
  useEffect(() => {
    let cancelled = false;
    diagnoseServiceChannelAction(slug, { apiKeyId })
      .then((r) => {
        if (!cancelled) setResult(r as Diagnosis);
      })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [slug, apiKeyId]);

  const simulated = roles.trim() !== "" || groups.trim() !== "";

  return (
    <>
      {result ? (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="soft" className="font-mono text-[10px]">
              {result.channel.credentialMode}
            </Badge>
            <Badge variant="soft" className="font-mono text-[10px]">
              {result.channel.mode}
            </Badge>
            {result.channel.revoked ? (
              <Badge variant="destructive" className="text-[10px]">
                {t("revoked")}
              </Badge>
            ) : null}
            {result.abacActive ? (
              <Badge variant="outline" className="text-[10px]">
                {t("abacActive")}
              </Badge>
            ) : null}
            {(result.knowledgeTags?.length ?? 0) > 0 ? (
              <Badge variant="outline" className="font-mono text-[10px]">
                {t("slice", { tags: result.knowledgeTags!.join(", ") })}
              </Badge>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <Label>{simulated ? t("collectionsSimulated") : t("collections")}</Label>
            {result.collections.length === 0 ? (
              <p className="text-muted-foreground text-[12px]">{t("noCollections")}</p>
            ) : (
              <ul className="grid gap-1">
                {result.collections.map((c) => (
                  <li key={c.collectionId} className="flex items-center gap-2 text-[13px]">
                    {c.reachable ? (
                      <CheckCircle2 className="text-success size-4 shrink-0" aria-hidden />
                    ) : (
                      <XCircle className="text-destructive size-4 shrink-0" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <span className="text-muted-foreground text-[11px]">
                      {t(`reason.${c.reason}`)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="border-border-subtle grid gap-3 rounded-lg border p-3">
            <Label className="text-[12px]">{t("simulatorLabel")}</Label>
            <div className="grid grid-cols-2 gap-2">
              <Input
                aria-label={t("rolesPlaceholder")}
                placeholder={t("rolesPlaceholder")}
                value={roles}
                onChange={(e) => setRoles(e.target.value)}
              />
              <Input
                aria-label={t("groupsPlaceholder")}
                placeholder={t("groupsPlaceholder")}
                value={groups}
                onChange={(e) => setGroups(e.target.value)}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(
                  simulated
                    ? { subject: { roles: splitClaims(roles), groups: splitClaims(groups) } }
                    : {},
                )
              }
            >
              {simulated ? t("simulate") : t("resetSimulation")}
            </Button>
          </div>

          <div className="border-border-subtle grid gap-3 rounded-lg border p-3">
            <Label htmlFor="probe-bearer" className="text-[12px]">
              {t("probeLabel")}
            </Label>
            <div className="flex gap-2">
              <Input
                id="probe-bearer"
                type="password"
                autoComplete="off"
                value={probe}
                onChange={(e) => setProbe(e.target.value)}
                className="flex-1"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || probe.trim().length < 8}
                onClick={() => void run({ probeBearer: probe.trim() })}
              >
                {t("probeButton")}
              </Button>
            </div>
            {result.probe ? (
              <p className="text-[12px]">
                {!result.probe.recognised
                  ? t("probeUnknown")
                  : result.probe.thisChannel
                    ? t("probeThisChannel")
                    : result.probe.serviceSlug
                      ? t("probeOtherService", { slug: result.probe.serviceSlug })
                      : t("probeStandalone")}
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground text-[12px]">{t("loading")}</p>
      )}
    </>
  );
}
