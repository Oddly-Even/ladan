"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { toast } from "sonner";
import { ChevronDown, Layers, Loader2, MoreHorizontal } from "lucide-react";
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
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  initialDiscovery?: { enabled: boolean; pinned: string[]; mode?: "discovery" | "code" } | null;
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
  const [exposureMode, setExposureMode] = useState<"flat" | "discovery" | "code">(
    !initialDiscovery?.enabled ? "flat" : (initialDiscovery.mode ?? "discovery"),
  );
  const [pinned, setPinned] = useState<string[]>(initialDiscovery?.pinned ?? []);
  const [expandedTools, setExpandedTools] = useState<Set<string>>(new Set());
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
        setExposureMode(
          !initialDiscovery?.enabled ? "flat" : (initialDiscovery.mode ?? "discovery"),
        );
        setPinned(initialDiscovery?.pinned ?? []);
        setExpandedTools(new Set());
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

  function toggleToolRow(serverId: string) {
    setExpandedTools((prev) => {
      const next = new Set(prev);
      if (next.has(serverId)) next.delete(serverId);
      else next.add(serverId);
      return next;
    });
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
      const discoveryConfig =
        exposureMode === "flat"
          ? null
          : exposureMode === "code"
            ? { enabled: true, pinned: [], mode: "code" as const }
            : { enabled: true, pinned: effectivePinned, mode: "discovery" as const };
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
        // Drop members whose server was deleted out from under the gateway —
        // they're not in `candidates` (which is every live non-unified server),
        // so they can't be configured here and would fail server validation.
        // This lets an operator recover a gateway left with a dangling member.
        const liveMembers = members.filter((m) => candidatesById.has(m.serverId));
        await updateUnifiedMembersAction(existingSlug!, {
          members: liveMembers,
          discoveryConfig,
        });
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
                <div className="border-border bg-background overflow-hidden rounded-lg border">
                  <Table className="table-fixed">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="w-10 pl-4">
                          <span className="sr-only">{t("membersTitle")}</span>
                        </TableHead>
                        <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                          {t("colServer")}
                        </TableHead>
                        <TableHead className="text-muted-foreground w-28 text-[11px] font-normal tracking-wide uppercase">
                          {t("colTools")}
                        </TableHead>
                        <TableHead className="text-muted-foreground w-[240px] text-[11px] font-normal tracking-wide uppercase">
                          {t("prefixLabel")}
                        </TableHead>
                        <TableHead className="w-20 pr-4">
                          <span className="sr-only">{t("rowActionsAria")}</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {candidates.map((cand) => {
                        const selected = selectedById.get(cand.id);
                        const isSelected = Boolean(selected);
                        const dupPrefix =
                          selected && prefixCounts.get(selected.prefix)! > 1 ? true : false;
                        const badPrefix = selected ? !PREFIX_RE.test(selected.prefix) : false;
                        const hasTools = cand.toolNames.length > 0;
                        const toolsOpen = expandedTools.has(cand.id);
                        return (
                          <Fragment key={cand.id}>
                            <TableRow
                              className={cn(
                                "hover:bg-surface-2 has-aria-expanded:bg-transparent",
                                toolsOpen && "border-b-0",
                              )}
                            >
                              <TableCell className="w-10 pt-3 pl-4 align-top">
                                <Checkbox
                                  checked={isSelected}
                                  onCheckedChange={(checked) =>
                                    toggleMember(cand, checked === true)
                                  }
                                  aria-label={cand.name}
                                  className="mt-0.5"
                                />
                              </TableCell>
                              <TableCell truncate className="align-top">
                                <div className="grid min-w-0 gap-0.5">
                                  <div className="flex min-w-0 items-center gap-2">
                                    <span className="truncate text-sm font-medium">
                                      {cand.name}
                                    </span>
                                    <AuthModeBadge mode={cand.authMode} />
                                  </div>
                                  <span className="text-muted-foreground truncate font-mono text-[11px]">
                                    {cand.slug}
                                  </span>
                                </div>
                              </TableCell>
                              <TableCell className="w-28 pt-3.5 align-top">
                                {hasTools ? (
                                  <span className="text-muted-foreground text-[11px]">
                                    {t("toolCount", { count: cand.toolNames.length })}
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground text-[11px] italic">
                                    {t("noTools")}
                                  </span>
                                )}
                              </TableCell>
                              <TableCell className="w-[240px] align-top">
                                {isSelected ? (
                                  <div className="grid gap-1">
                                    <Input
                                      id={`prefix-${cand.id}`}
                                      value={selected!.prefix}
                                      aria-label={t("prefixLabel")}
                                      aria-invalid={dupPrefix || badPrefix || undefined}
                                      className="h-8 w-full font-mono text-[12px]"
                                      onChange={(e) => setPrefix(cand.id, e.target.value)}
                                    />
                                    {dupPrefix ? (
                                      <p className="text-destructive text-[10px] whitespace-normal">
                                        {t("prefixDuplicate")}
                                      </p>
                                    ) : badPrefix ? (
                                      <p className="text-destructive text-[10px] whitespace-normal">
                                        {t("prefixInvalid")}
                                      </p>
                                    ) : null}
                                  </div>
                                ) : (
                                  <span className="text-muted-foreground/60 text-[12px]">—</span>
                                )}
                              </TableCell>
                              <TableCell className="w-20 pt-2.5 pr-4 align-top">
                                <div className="flex items-center justify-end gap-0.5">
                                  {hasTools ? (
                                    <button
                                      type="button"
                                      onClick={() => toggleToolRow(cand.id)}
                                      aria-expanded={toolsOpen}
                                      aria-label={t("expandToolsAria")}
                                      className="text-muted-foreground hover:text-foreground inline-flex size-7 items-center justify-center rounded-md transition-colors"
                                    >
                                      <ChevronDown
                                        className={cn(
                                          "size-4 transition-transform",
                                          toolsOpen && "rotate-180",
                                        )}
                                      />
                                    </button>
                                  ) : null}
                                  <DropdownMenu>
                                    <DropdownMenuTrigger
                                      render={
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon-sm"
                                          aria-label={t("rowActionsAria")}
                                        >
                                          <MoreHorizontal />
                                        </Button>
                                      }
                                    />
                                    <DropdownMenuContent align="end">
                                      {isSelected ? (
                                        <DropdownMenuItem
                                          variant="destructive"
                                          onClick={() => toggleMember(cand, false)}
                                        >
                                          {t("removeFromGateway")}
                                        </DropdownMenuItem>
                                      ) : (
                                        <DropdownMenuItem onClick={() => toggleMember(cand, true)}>
                                          {t("addToGateway")}
                                        </DropdownMenuItem>
                                      )}
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </TableCell>
                            </TableRow>
                            {toolsOpen && hasTools ? (
                              <TableRow className="hover:bg-transparent">
                                <TableCell colSpan={5} className="bg-surface-1 px-4 pt-0 pb-3">
                                  <div className="flex flex-wrap items-center gap-1">
                                    {cand.toolNames.map((base) => (
                                      <Badge
                                        key={base}
                                        variant="soft"
                                        className="font-mono text-[10px] font-normal"
                                      >
                                        {isSelected ? `${selected!.prefix}__${base}` : base}
                                      </Badge>
                                    ))}
                                  </div>
                                </TableCell>
                              </TableRow>
                            ) : null}
                          </Fragment>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </section>

            <section className="border-border grid gap-3 rounded-lg border p-4">
              <div className="grid gap-0.5">
                <span className="font-medium">{t("exposureLabel")}</span>
                <span className="text-muted-foreground text-[11px] leading-relaxed">
                  {t("exposureHelp")}
                </span>
              </div>
              <RadioGroup
                value={exposureMode}
                onValueChange={(v) => setExposureMode(v as "flat" | "discovery" | "code")}
              >
                {(["flat", "discovery", "code"] as const).map((m) => (
                  <RadioGroupCard
                    key={m}
                    value={m}
                    title={t(`exposureMode_${m}_label`)}
                    description={t(`exposureMode_${m}_help`)}
                  />
                ))}
              </RadioGroup>

              {exposureMode === "discovery" && finalNames.length > 0 ? (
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
