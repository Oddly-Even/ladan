"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { toast } from "sonner";
import { Layers, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { createUnifiedServerAction, updateUnifiedMembersAction } from "@/app/actions/mcp-unified";
import { AuthSection, type AuthMode } from "./auth-section";
import { AuthModeBadge } from "../auth-mode-badge";

/** A server eligible to be a member of a unified server (i.e. not itself unified). */
export type MemberCandidate = {
  id: string;
  slug: string;
  name: string;
  authMode: AuthMode;
  /** Base (unprefixed) tool names the member exposes. */
  toolNames: string[];
};

type SelectedMember = { serverId: string; prefix: string };

const PREFIX_RE = /^[a-z0-9_]{1,32}$/;

function sanitizePrefix(slug: string): string {
  const cleaned = slug
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 32);
  return cleaned || "m";
}

export function UnifiedServerDialog({
  open,
  onOpenChange,
  candidates,
  mode,
  slug: existingSlug,
  initialName,
  initialMembers,
  initialDiscovery,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  candidates: MemberCandidate[];
  mode: "create" | "edit";
  /** Edit mode: the immutable slug of the unified server being edited. */
  slug?: string;
  initialName?: string;
  initialMembers?: SelectedMember[];
  initialDiscovery?: { enabled: boolean; pinned: string[] } | null;
}) {
  const t = useTranslations("McpServers.unified");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  const candidatesById = useMemo(() => new Map(candidates.map((c) => [c.id, c])), [candidates]);

  const [slug, setSlug] = useState("");
  const [name, setName] = useState(initialName ?? "");
  const [authMode, setAuthMode] = useState<AuthMode>("api_key");
  const [inheritScopes, setInheritScopes] = useState(true);
  const [scopesOverride, setScopesOverride] = useState<string[]>([]);
  const [members, setMembers] = useState<SelectedMember[]>(initialMembers ?? []);
  const [discoveryEnabled, setDiscoveryEnabled] = useState(initialDiscovery?.enabled ?? false);
  const [pinned, setPinned] = useState<string[]>(initialDiscovery?.pinned ?? []);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      setTimeout(() => {
        setSlug("");
        setName(initialName ?? "");
        setAuthMode("api_key");
        setInheritScopes(true);
        setScopesOverride([]);
        setMembers(initialMembers ?? []);
        setDiscoveryEnabled(initialDiscovery?.enabled ?? false);
        setPinned(initialDiscovery?.pinned ?? []);
        setSubmitting(false);
      }, 200);
    }
  }, [open, initialName, initialMembers, initialDiscovery]);

  const selectedById = useMemo(() => new Map(members.map((m) => [m.serverId, m])), [members]);

  // Final (prefixed) wire tool names, per member + flattened, for preview +
  // the discovery pinned picker. Mirrors the server's `prefix__tool` naming.
  const finalNames = useMemo(() => {
    const out: string[] = [];
    for (const m of members) {
      const cand = candidatesById.get(m.serverId);
      if (!cand) continue;
      for (const base of cand.toolNames) out.push(`${m.prefix}__${base}`);
    }
    return out;
  }, [members, candidatesById]);

  // Pinned selections that still correspond to a live final name. Derived (not
  // an effect) so removing a member just drops its pins from what we submit —
  // stale entries linger harmlessly in `pinned` state but never persist.
  const effectivePinned = useMemo(
    () => pinned.filter((p) => finalNames.includes(p)),
    [pinned, finalNames],
  );

  const prefixCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of members) counts.set(m.prefix, (counts.get(m.prefix) ?? 0) + 1);
    return counts;
  }, [members]);

  function toggleMember(cand: MemberCandidate, checked: boolean) {
    setMembers((prev) => {
      if (checked) {
        if (prev.some((m) => m.serverId === cand.id)) return prev;
        // Pick a default prefix from the slug, avoiding a clash with existing ones.
        const taken = new Set(prev.map((m) => m.prefix));
        let prefix = sanitizePrefix(cand.slug);
        if (taken.has(prefix)) {
          for (let i = 2; ; i += 1) {
            const next = `${prefix}_${i}`.slice(0, 32);
            if (!taken.has(next)) {
              prefix = next;
              break;
            }
          }
        }
        return [...prev, { serverId: cand.id, prefix }];
      }
      return prev.filter((m) => m.serverId !== cand.id);
    });
  }

  function setPrefix(serverId: string, prefix: string) {
    setMembers((prev) => prev.map((m) => (m.serverId === serverId ? { ...m, prefix } : m)));
  }

  const prefixesValid = members.every(
    (m) => PREFIX_RE.test(m.prefix) && prefixCounts.get(m.prefix) === 1,
  );
  const canSubmit =
    members.length > 0 &&
    prefixesValid &&
    (mode === "edit" || (slug.trim().length > 0 && name.trim().length > 0));

  async function onSubmit() {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const discoveryConfig = discoveryEnabled ? { enabled: true, pinned: effectivePinned } : null;
      if (mode === "create") {
        const auth =
          authMode === "api_key"
            ? ({ mode: "api_key" } as const)
            : authMode === "none"
              ? ({ mode: "none" } as const)
              : ({ mode: "oauth", requiredScopes: inheritScopes ? null : scopesOverride } as const);
        const created = await createUnifiedServerAction({
          slug,
          name,
          members,
          discoveryConfig,
          auth,
        });
        onOpenChange(false);
        router.push(`/mcp-servers/${created.slug}`);
      } else {
        await updateUnifiedMembersAction(existingSlug!, { members, discoveryConfig });
        onOpenChange(false);
        router.refresh();
        toast.success(t("toastUpdated"));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(90vh,780px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="border-border border-b px-6 py-5">
          <div className="flex items-start gap-3">
            <div className="bg-brand-muted text-brand mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg">
              <Layers className="size-4" />
            </div>
            <div className="grid min-w-0 gap-1">
              <DialogTitle className="leading-tight">
                {mode === "create" ? t("createTitle") : t("editTitle")}
              </DialogTitle>
              <DialogDescription>{t("description")}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="grid gap-6">
            {mode === "create" ? (
              <section className="grid gap-4">
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="grid gap-2">
                    <Label htmlFor="u-slug">{t("slugLabel")}</Label>
                    <Input
                      id="u-slug"
                      required
                      pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                      placeholder="assistant"
                      value={slug}
                      onChange={(e) => setSlug(e.target.value)}
                    />
                    <p className="text-muted-foreground text-[11px]">
                      {t("slugHelp", { pattern: "/mcp/{slug}" })}
                    </p>
                  </div>
                  <div className="grid content-start gap-2">
                    <Label htmlFor="u-name">{t("nameLabel")}</Label>
                    <Input
                      id="u-name"
                      required
                      placeholder={t("namePlaceholder")}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                </div>
                <AuthSection
                  mode={authMode}
                  inherit={inheritScopes}
                  scopes={scopesOverride}
                  onModeChange={setAuthMode}
                  onInheritChange={setInheritScopes}
                  onScopesChange={setScopesOverride}
                />
              </section>
            ) : null}

            <section className="grid gap-3">
              <div className="grid gap-1">
                <h3 className="text-sm font-medium">{t("membersTitle")}</h3>
                <p className="text-muted-foreground text-[11px] leading-relaxed">
                  {t("membersHelp")}
                </p>
              </div>

              {candidates.length === 0 ? (
                <p className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-3 py-8 text-center text-[12px]">
                  {t("noCandidates")}
                </p>
              ) : (
                <ul className="border-border bg-background divide-border divide-y overflow-hidden rounded-lg border">
                  {candidates.map((cand) => {
                    const selected = selectedById.get(cand.id);
                    const isSelected = Boolean(selected);
                    const dupPrefix =
                      selected && prefixCounts.get(selected.prefix)! > 1 ? true : false;
                    const badPrefix = selected ? !PREFIX_RE.test(selected.prefix) : false;
                    return (
                      <li key={cand.id} className="grid gap-2 px-3 py-3">
                        <label className="flex cursor-pointer items-start gap-3">
                          <input
                            type="checkbox"
                            className="accent-brand mt-1"
                            checked={isSelected}
                            onChange={(e) => toggleMember(cand, e.target.checked)}
                          />
                          <span className="grid min-w-0 flex-1 gap-1">
                            <span className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium">{cand.name}</span>
                              <AuthModeBadge mode={cand.authMode} />
                            </span>
                            <span className="text-muted-foreground font-mono text-[11px]">
                              {cand.slug}
                              {cand.toolNames.length > 0
                                ? ` · ${t("toolCount", { count: cand.toolNames.length })}`
                                : ` · ${t("noTools")}`}
                            </span>
                          </span>
                        </label>

                        {isSelected ? (
                          <div className="ml-7 grid gap-2 sm:grid-cols-[200px_minmax(0,1fr)] sm:items-start">
                            <div className="grid gap-1">
                              <Label htmlFor={`prefix-${cand.id}`} className="text-[11px]">
                                {t("prefixLabel")}
                              </Label>
                              <Input
                                id={`prefix-${cand.id}`}
                                value={selected!.prefix}
                                aria-invalid={dupPrefix || badPrefix || undefined}
                                className="h-8 font-mono text-[12px]"
                                onChange={(e) => setPrefix(cand.id, e.target.value)}
                              />
                              {dupPrefix ? (
                                <p className="text-destructive text-[10px]">
                                  {t("prefixDuplicate")}
                                </p>
                              ) : badPrefix ? (
                                <p className="text-destructive text-[10px]">{t("prefixInvalid")}</p>
                              ) : null}
                            </div>
                            {cand.toolNames.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-1 self-center">
                                {cand.toolNames.map((base) => (
                                  <Badge
                                    key={base}
                                    variant="soft"
                                    className="font-mono text-[10px] font-normal"
                                  >
                                    {selected!.prefix}__{base}
                                  </Badge>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="border-border grid gap-3 rounded-lg border p-4">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={discoveryEnabled}
                  onChange={(e) => setDiscoveryEnabled(e.target.checked)}
                />
                <div className="grid gap-0.5">
                  <span className="font-medium">{t("discoveryLabel")}</span>
                  <span className="text-muted-foreground text-[11px] leading-relaxed">
                    {t("discoveryHelp")}
                  </span>
                </div>
              </label>

              {discoveryEnabled && finalNames.length > 0 ? (
                <div className="border-border bg-surface-2/40 grid gap-2 rounded-md border p-3">
                  <div className="grid gap-0.5">
                    <span className="text-xs font-medium">{t("pinnedPickerLabel")}</span>
                    <span className="text-muted-foreground text-[11px]">{t("pinnedHelp")}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {finalNames.map((fn) => {
                      const on = pinned.includes(fn);
                      return (
                        <button
                          key={fn}
                          type="button"
                          onClick={() =>
                            setPinned((prev) =>
                              prev.includes(fn) ? prev.filter((p) => p !== fn) : [...prev, fn],
                            )
                          }
                          aria-pressed={on}
                          className={cn(
                            "rounded-full border px-2 py-0.5 font-mono text-[10px] transition-colors",
                            on
                              ? "border-brand bg-brand-muted text-brand"
                              : "border-border text-muted-foreground hover:bg-surface-2",
                          )}
                        >
                          {fn}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </section>
          </div>
        </div>

        <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {tCommon("cancel")}
          </Button>
          <Button type="button" onClick={onSubmit} disabled={!canSubmit || submitting}>
            {submitting ? <Loader2 className="size-4 animate-spin" /> : null}
            {mode === "create"
              ? submitting
                ? t("creating")
                : t("create")
              : submitting
                ? tCommon("saving")
                : tCommon("save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
