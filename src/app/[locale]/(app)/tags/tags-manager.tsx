"use client";

import { useMemo, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { useAbility } from "@casl/react";
import { Plus, Sparkles, Tags, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { ColumnDef } from "@tanstack/react-table";

import type { AppAbility } from "@/lib/auth/rbac";
import type { TagUsage, TagVocabularyRow, TagVocabularyFacet } from "@/lib/tag-vocabulary";
import type {
  AddVocabularyEntryResult,
  VocabularyCandidate,
  SuggestVocabularyResult,
} from "@/lib/commands/tags";
import {
  addTagVocabularyEntryAction,
  applyTagVocabularyAction,
  deleteTagVocabularyAction,
  suggestTagVocabularyAction,
} from "@/app/actions/tags";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

type VocabRow = TagVocabularyRow & { count: number; docCount: number };

export function TagsManager({
  vocabulary,
  usage,
  docCounts,
}: {
  vocabulary: TagVocabularyRow[];
  usage: TagUsage[];
  /** Per-key document reach (doc ∪ owning-source match) — see documentMatchCountsByTag. */
  docCounts: Record<string, number>;
}) {
  const t = useTranslations("Tags");
  const ability = useAbility<AppAbility>();
  const canManage = ability.can("manage", "Tag");

  const countByKey = useMemo(() => new Map(usage.map((u) => [u.key, u.count])), [usage]);
  const rows: VocabRow[] = useMemo(
    () =>
      vocabulary.map((v) => ({
        ...v,
        count: countByKey.get(v.key) ?? 0,
        docCount: docCounts[v.key] ?? 0,
      })),
    [vocabulary, countByKey, docCounts],
  );
  const approvedRows = useMemo(() => rows.filter((r) => r.status === "approved"), [rows]);
  // Content tags in use that aren't in the vocabulary. `usage` is already
  // content-scoped (tagUsageCounts filters scope='content'), so domain (ABAC)
  // tags never appear here.
  const offVocabulary = useMemo(() => usage.filter((u) => !u.inVocabulary), [usage]);

  return (
    <div className="grid gap-8">
      {canManage ? <SuggestVocabularyControl /> : null}

      <section className="grid gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-foreground text-[15px] font-semibold">{t("vocabulary.title")}</h2>
            <p className="text-muted-foreground text-[13px]">{t("vocabulary.subtitle")}</p>
          </div>
          {canManage ? <AddTagControl /> : null}
        </div>
        {rows.length === 0 ? (
          <EmptyState
            icon={<Sparkles className="size-5" aria-hidden />}
            title={t("vocabulary.emptyTitle")}
            description={t("vocabulary.emptyDescription")}
          />
        ) : (
          <VocabularyTable rows={rows} canManage={canManage} />
        )}
      </section>

      {canManage ? (
        <ConsolidateSection offVocabulary={offVocabulary} approved={approvedRows} />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Add tag manually
// ---------------------------------------------------------------------------

const NO_FACET = "__none__";

function AddTagControl() {
  const t = useTranslations("Tags");
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [description, setDescription] = useState("");
  const [facet, setFacet] = useState<string>(NO_FACET);
  const [isPending, startTransition] = useTransition();

  const reset = () => {
    setLabel("");
    setDescription("");
    setFacet(NO_FACET);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    startTransition(async () => {
      try {
        const res = (await addTagVocabularyEntryAction({
          label: label.trim(),
          description: description.trim() || null,
          facet: facet === NO_FACET ? null : (facet as TagVocabularyFacet),
        })) as AddVocabularyEntryResult;
        if (!res.ok) {
          toast.error(t("add.exists", { key: res.key }));
          return;
        }
        toast.success(t("add.added", { label: res.label }));
        setOpen(false);
        reset();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  };

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Plus className="size-4" aria-hidden />
        {t("add.action")}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) reset();
        }}
        title={t("add.title")}
        description={t("add.description")}
        onSubmit={submit}
        submitLabel={isPending ? t("add.adding") : t("add.submit")}
        submitting={isPending}
        submitDisabled={!label.trim()}
      >
        <div className="grid gap-2">
          <Label htmlFor="addTagLabel">{t("add.labelLabel")}</Label>
          <Input
            id="addTagLabel"
            required
            maxLength={60}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t("add.labelPlaceholder")}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="addTagDescription">{t("add.descriptionLabel")}</Label>
          <Input
            id="addTagDescription"
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("add.descriptionPlaceholder")}
          />
          <p className="text-muted-foreground text-xs">{t("add.descriptionHint")}</p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="addTagFacet">{t("add.facetLabel")}</Label>
          <Select value={facet} onValueChange={(v) => setFacet((v as string) || NO_FACET)}>
            <SelectTrigger id="addTagFacet" className="w-full">
              <SelectValue>
                {(v: unknown) => (v === NO_FACET ? t("add.facetNone") : t(`facet.${v}`))}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_FACET}>{t("add.facetNone")}</SelectItem>
              {(["topic", "content-type", "audience"] as const).map((f) => (
                <SelectItem key={f} value={f}>
                  {t(`facet.${f}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </FormDialog>
    </>
  );
}

// ---------------------------------------------------------------------------
// Suggest vocabulary
// ---------------------------------------------------------------------------

function SuggestVocabularyControl() {
  const t = useTranslations("Tags");
  const [isSuggesting, startSuggest] = useTransition();
  const [candidates, setCandidates] = useState<VocabularyCandidate[] | null>(null);
  const [open, setOpen] = useState(false);

  const suggest = () => {
    startSuggest(async () => {
      try {
        const res = (await suggestTagVocabularyAction({})) as SuggestVocabularyResult;
        if (!res.ok) {
          toast.error(t("errors.noHelperModel"));
          return;
        }
        if (res.candidates.length === 0) {
          toast.info(t("suggest.none"));
          return;
        }
        setCandidates(res.candidates);
        setOpen(true);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  };

  return (
    <Card className="border-brand-ring bg-brand-muted/30 flex flex-row flex-wrap items-center justify-between gap-4 p-4">
      <div className="min-w-0">
        <h2 className="text-foreground text-[14px] font-semibold">{t("suggest.title")}</h2>
        <p className="text-muted-foreground text-[13px]">{t("suggest.description")}</p>
      </div>
      <Button onClick={suggest} disabled={isSuggesting}>
        <Sparkles className="size-4" aria-hidden />
        {isSuggesting ? t("suggest.running") : t("suggest.action")}
      </Button>
      {candidates ? (
        <CandidateSheet
          open={open}
          onOpenChange={setOpen}
          candidates={candidates}
          onApplied={() => {
            setOpen(false);
            setCandidates(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function CandidateSheet({
  open,
  onOpenChange,
  candidates,
  onApplied,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  candidates: VocabularyCandidate[];
  onApplied: () => void;
}) {
  const t = useTranslations("Tags");
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(candidates.map((c) => c.key)),
  );
  const [isApplying, startApply] = useTransition();

  const toggle = (key: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const approve = () => {
    const chosen = candidates.filter((c) => selected.has(c.key));
    if (chosen.length === 0) return;
    const merges = chosen.flatMap((c) => c.mergeFrom.map((from) => ({ from, to: c.key })));
    startApply(async () => {
      try {
        await applyTagVocabularyAction({
          approve: chosen.map((c) => ({
            key: c.key,
            label: c.label,
            description: c.description,
            facet: c.facet,
          })),
          merges,
        });
        toast.success(t("suggest.approved", { count: chosen.length }));
        onApplied();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("suggest.reviewTitle")}</SheetTitle>
          <SheetDescription>{t("suggest.reviewDescription")}</SheetDescription>
        </SheetHeader>
        <div className="grid gap-2 px-4 pb-6">
          {candidates.map((c) => (
            <label
              key={c.key}
              className="border-border/70 bg-muted/30 hover:bg-muted/60 flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 transition-colors"
            >
              <Checkbox
                checked={selected.has(c.key)}
                onCheckedChange={(v) => toggle(c.key, v === true)}
                className="mt-0.5"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-foreground text-[13px] font-medium">{c.label}</span>
                  <code className="text-muted-foreground text-[11px]">{c.key}</code>
                  {c.facet ? (
                    <Badge variant="outline" className="text-[10px]">
                      {t(`facet.${c.facet}`)}
                    </Badge>
                  ) : null}
                </div>
                {c.description ? (
                  <p className="text-muted-foreground mt-0.5 text-[12px]">{c.description}</p>
                ) : null}
                {c.mergeFrom.length > 0 ? (
                  <p className="text-muted-foreground mt-1 text-[11px]">
                    {t("suggest.merges", { keys: c.mergeFrom.join(", ") })}
                  </p>
                ) : null}
              </div>
            </label>
          ))}
        </div>
        <SheetFooter className="bg-popover sticky bottom-0 flex-row items-center gap-2 border-t">
          <span className="text-muted-foreground mr-auto text-[12px]">
            {t("suggest.selectedCount", { count: selected.size })}
          </span>
          <Button onClick={approve} disabled={isApplying || selected.size === 0}>
            {isApplying ? t("suggest.approving") : t("suggest.approveAction")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Vocabulary table
// ---------------------------------------------------------------------------

function VocabularyTable({ rows, canManage }: { rows: VocabRow[]; canManage: boolean }) {
  const t = useTranslations("Tags");
  const [isPending, startTransition] = useTransition();

  const remove = (key: string) =>
    startTransition(async () => {
      try {
        await deleteTagVocabularyAction([key]);
        toast.success(t("vocabulary.deleted"));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });

  const columns: ColumnDef<VocabRow>[] = [
    {
      id: "label",
      header: t("vocabulary.columns.label"),
      cell: ({ row }) => (
        <div className="min-w-0">
          <span className="text-foreground font-medium">{row.original.label}</span>
          <code className="text-muted-foreground ml-2 text-[11px]">{row.original.key}</code>
          {row.original.description ? (
            <p className="text-muted-foreground mt-0.5 text-[12px]">{row.original.description}</p>
          ) : null}
        </div>
      ),
    },
    {
      id: "facet",
      header: t("vocabulary.columns.facet"),
      cell: ({ row }) =>
        row.original.facet ? (
          <Badge variant="outline" className="text-[10px]">
            {t(`facet.${row.original.facet}`)}
          </Badge>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
      meta: { width: "w-32" },
    },
    {
      id: "status",
      header: t("vocabulary.columns.status"),
      cell: ({ row }) => (
        <StatusBadge tone={row.original.status === "approved" ? "positive" : "neutral"}>
          {t(`status.${row.original.status}`)}
        </StatusBadge>
      ),
      meta: { width: "w-32" },
    },
    {
      id: "count",
      header: t("vocabulary.columns.usage"),
      cell: ({ row }) => <span className="tabular-nums">{row.original.count}</span>,
    },
    {
      id: "docCount",
      header: t("vocabulary.columns.documents"),
      cell: ({ row }) => <span className="tabular-nums">{row.original.docCount}</span>,
      meta: { width: "w-20", align: "right" },
    },
    ...(canManage
      ? [
          {
            id: "actions",
            header: () => <span className="sr-only">{t("vocabulary.columns.actions")}</span>,
            cell: ({ row }) => (
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                disabled={isPending}
                aria-label={t("vocabulary.delete")}
                onClick={() => remove(row.original.key)}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            ),
            meta: { width: "w-12", align: "right" },
          } satisfies ColumnDef<VocabRow>,
        ]
      : []),
  ];

  return <DataTable columns={columns} data={rows} getRowId={(r) => r.key} />;
}

// ---------------------------------------------------------------------------
// Consolidate off-vocabulary tags
// ---------------------------------------------------------------------------

function ConsolidateSection({
  offVocabulary,
  approved,
}: {
  offVocabulary: TagUsage[];
  approved: VocabRow[];
}) {
  const t = useTranslations("Tags");

  return (
    <section className="grid gap-3">
      <h2 className="text-foreground text-[15px] font-semibold">{t("consolidate.title")}</h2>
      <p className="text-muted-foreground text-[13px]">{t("consolidate.subtitle")}</p>
      {offVocabulary.length === 0 ? (
        <EmptyState
          icon={<Tags className="size-5" aria-hidden />}
          title={t("consolidate.emptyTitle")}
          description={t("consolidate.emptyDescription")}
        />
      ) : (
        <div className="grid gap-2">
          {offVocabulary.map((u) => (
            <ConsolidateRow key={u.key} usage={u} approved={approved} />
          ))}
        </div>
      )}
    </section>
  );
}

function ConsolidateRow({ usage, approved }: { usage: TagUsage; approved: VocabRow[] }) {
  const t = useTranslations("Tags");
  const [to, setTo] = useState<string>("");
  const [isPending, startTransition] = useTransition();

  const merge = () => {
    if (!to) return;
    startTransition(async () => {
      try {
        await applyTagVocabularyAction({ approve: [], merges: [{ from: usage.key, to }] });
        toast.success(t("consolidate.merged"));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  };

  return (
    <div className="border-border/70 bg-muted/30 flex flex-wrap items-center gap-3 rounded-md border px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <span className="text-foreground text-[13px] font-medium">{usage.label}</span>
        <code className="text-muted-foreground ml-2 text-[11px]">{usage.key}</code>
        <span className="text-muted-foreground ml-2 text-[12px]">
          {t("consolidate.usageCount", { count: usage.count })}
        </span>
      </div>
      <Select value={to} onValueChange={(v) => setTo(v ?? "")}>
        <SelectTrigger className="w-56" aria-label={t("consolidate.mergeInto")}>
          <SelectValue placeholder={t("consolidate.mergeInto")}>
            {(v) => approved.find((a) => a.key === v)?.label ?? v}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {approved.map((a) => (
            <SelectItem key={a.key} value={a.key}>
              {a.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button variant="outline" size="sm" onClick={merge} disabled={isPending || !to}>
        {t("consolidate.mergeAction")}
      </Button>
    </div>
  );
}
