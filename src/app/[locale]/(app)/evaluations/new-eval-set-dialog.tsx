"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SelectableList, type SelectableItem } from "@/components/ui/selectable-list";
import type { EvalSetGrantOption } from "@/lib/eval/arm-options";
import type { EvalCollectionOption } from "@/lib/eval/store";
import type { MatchGrain } from "@/lib/eval/types";
import { createEvalSetAction } from "@/app/actions/evaluations";

const MANUAL = "__manual__";

export function NewEvalSetDialog({
  collections,
  grants,
  openButtonLabel,
  defaultOpen = false,
  defaultServiceSlug = null,
}: {
  collections: EvalCollectionOption[];
  grants: EvalSetGrantOption[];
  openButtonLabel: string;
  /** `?new=1` deep link — open on mount, pre-seeded. */
  defaultOpen?: boolean;
  /** With `defaultOpen`: pre-select this service's channel grant. */
  defaultServiceSlug?: string | null;
}) {
  const router = useRouter();
  const t = useTranslations("Evaluations.newSetDialog");
  const tCommon = useTranslations("Common");
  const [open, setOpen] = useState(false);
  const [grantChoice, setGrantChoice] = useState<string>(MANUAL);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [matchGrain, setMatchGrain] = useState<MatchGrain>("document");
  const [submitting, setSubmitting] = useState(false);
  // Service-first: with a service picked, the derived spaces render as a
  // summary line and the checkbox list stays behind an "Ändra" click. Manual
  // scope shows the list directly.
  const [editingCollections, setEditingCollections] = useState(true);
  // The last auto-prefilled name; only that exact value is ever overwritten.
  const lastAutoName = useRef("");

  // Once a collection is picked, the set is locked to its embedding model — a
  // single search can't cross vector spaces. Other-model collections stay
  // visible but disabled so the constraint is legible, not a silent filter.
  const lockedModelId = useMemo(() => {
    for (const c of collections) if (selected.has(c.id)) return c.embeddingModelId;
    return null;
  }, [collections, selected]);

  const items: SelectableItem[] = collections.map((c) => ({
    id: c.id,
    label: c.name,
    sublabel: c.modelName,
    disabled: lockedModelId != null && c.embeddingModelId !== lockedModelId,
  }));

  /**
   * The grant's collections to pre-fill — narrowed to a single model (the grant's
   * first collection's), so the snapshot never violates the same-model rule.
   */
  function collectionsForGrant(grant: EvalSetGrantOption): string[] {
    // A null ceiling is unrestricted, so every collection is a candidate.
    const ids = grant.collectionIds === null ? null : new Set(grant.collectionIds);
    const cols = ids === null ? collections : collections.filter((c) => ids.has(c.id));
    if (cols.length === 0) return [];
    const model = cols[0]!.embeddingModelId;
    return cols.filter((c) => c.embeddingModelId === model).map((c) => c.id);
  }

  function chooseGrant(v: string) {
    setGrantChoice(v);
    if (v === MANUAL) {
      setEditingCollections(true);
      return; // keep the current manual selection
    }
    const grant = grants.find((g) => g.id === v);
    if (!grant) return;
    setSelected(new Set(collectionsForGrant(grant)));
    setEditingCollections(false);
    // Prefill the name from the service, but never clobber operator input:
    // only an empty field or our own previous prefill gets replaced.
    if (grant.service && (name === "" || name === lastAutoName.current)) {
      const auto = t("namePrefill", { service: grant.service.name });
      setName(auto);
      lastAutoName.current = auto;
    }
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function close() {
    setOpen(false);
    // Deep-link cleanup: drop `?new=1` (and its `service`) so a refresh after
    // dismissing doesn't reopen the dialog.
    if (openedFromUrl.current) {
      openedFromUrl.current = false;
      router.replace("/evaluations");
    }
    setTimeout(() => {
      setGrantChoice(MANUAL);
      setName("");
      setDescription("");
      setSelected(new Set());
      setMatchGrain("document");
      setEditingCollections(true);
      lastAutoName.current = "";
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await createEvalSetAction({
        collectionIds: [...selected],
        name,
        description: description.trim() || null,
        matchGrain,
        originGrantId: grantChoice === MANUAL ? null : grantChoice,
      });
      toast.success(t("toastSuccess"));
      // We're navigating to the new set — close() must not replace the URL.
      openedFromUrl.current = false;
      router.push(`/evaluations/${created.id}`);
      router.refresh();
      close();
    } catch (err) {
      // Localized headline; the server detail rides along as the description.
      toast.error(t("toastError"), {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSubmitting(false);
    }
  }

  const grantPicked = grantChoice !== MANUAL;
  const serviceGrants = grants.filter((g) => g.service);
  const otherGrants = grants.filter((g) => !g.service);
  const selectedNames = collections.filter((c) => selected.has(c.id)).map((c) => c.name);

  // A service with several channels yields several grants with the same
  // service name — disambiguate those options with the channel-grant name.
  const grantsPerService = new Map<string, number>();
  for (const g of serviceGrants) {
    grantsPerService.set(g.service!.id, (grantsPerService.get(g.service!.id) ?? 0) + 1);
  }
  const serviceGrantLabel = (g: EvalSetGrantOption) => {
    if ((grantsPerService.get(g.service!.id) ?? 0) <= 1) return g.service!.name;
    // Minted channel grants are named "{service} · {channel}" already — reuse
    // that instead of doubling the service name; compose only for renamed ones.
    return g.name.startsWith(g.service!.name)
      ? g.name
      : t("serviceChannelLabel", { service: g.service!.name, channel: g.name });
  };

  // Service-backed grants are the DEFAULT source: opening the dialog
  // pre-selects the first service so the set derives its channel grant and
  // collections; "manual" and standalone grants stay one click away.
  function openDialog(serviceSlug?: string | null) {
    const target =
      (serviceSlug ? grants.find((g) => g.service?.slug === serviceSlug) : undefined) ??
      grants.find((g) => g.service);
    if (target && grantChoice === MANUAL) chooseGrant(target.id);
    setOpen(true);
  }

  // `?new=1` deep link (the service page's "Aldrig utvärderad" CTA): open once
  // on mount, pre-seeded with the named service's channel grant. The URL params
  // are stripped on close so the dialog doesn't re-arm on refresh.
  const openedFromUrl = useRef(false);
  useEffect(() => {
    if (!defaultOpen || openedFromUrl.current || collections.length === 0) return;
    openedFromUrl.current = true;
    openDialog(defaultServiceSlug);
    // Mount-only by design: re-running on later grants/selection changes would
    // reopen a dialog the operator already closed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <Button onClick={() => openDialog()} disabled={collections.length === 0}>
        {openButtonLabel}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("title")}
        description={t("description")}
        contentClassName="sm:max-w-lg"
        onSubmit={onSubmit}
        submitLabel={submitting ? tCommon("saving") : t("create")}
        submitting={submitting}
        submitDisabled={!name || selected.size === 0}
      >
        <div className="grid gap-2">
          <Label htmlFor="set-grant">{t("grantLabel")}</Label>
          <Select value={grantChoice} onValueChange={(v) => v && chooseGrant(v)}>
            <SelectTrigger id="set-grant" className="w-full">
              {/* Base UI Select.Value renders the raw value — map it to the label. */}
              <SelectValue>
                {(value: unknown) => {
                  if (value === MANUAL || !value) return t("grantManual");
                  const grant = grants.find((g) => g.id === value);
                  if (!grant) return t("grantManual");
                  return grant.service ? serviceGrantLabel(grant) : grant.name;
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {/* Services lead as plain names; grants and the manual escape
                  hatch sit demoted under a labelled technical group. */}
              {serviceGrants.map((g) => (
                <SelectItem key={g.id} value={g.id}>
                  {serviceGrantLabel(g)}
                </SelectItem>
              ))}
              <SelectGroup>
                <SelectLabel>{t("technicalGroup")}</SelectLabel>
                <SelectItem value={MANUAL}>{t("grantManual")}</SelectItem>
                {otherGrants.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-[11px]">
            {serviceGrants.length > 0 ? t("grantHint") : t("noServicesHint")}
          </p>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="set-name">{t("nameLabel")}</Label>
          <Input
            id="set-name"
            required
            placeholder={t("namePlaceholder")}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        {grantPicked && !editingCollections ? (
          <div className="grid gap-2">
            <Label>{t("collectionsLabel")}</Label>
            <div className="border-input bg-muted/30 flex items-center justify-between gap-2 rounded-lg border py-1.5 pr-1.5 pl-3">
              <span className="text-foreground min-w-0 truncate text-[13px]">
                {selectedNames.length > 0 ? selectedNames.join(", ") : t("noCollections")}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0"
                onClick={() => setEditingCollections(true)}
              >
                {t("changeSelection")}
              </Button>
            </div>
            <p className="text-muted-foreground text-[11px]">{t("collectionsDerivedHint")}</p>
          </div>
        ) : (
          <div className="grid gap-2">
            <Label>{grantPicked ? t("collectionsFromGrantLabel") : t("collectionsLabel")}</Label>
            <SelectableList
              items={items}
              selected={selected}
              onToggle={toggle}
              searchPlaceholder={t("collectionsSearchPlaceholder")}
              emptyText={t("noCollections")}
              countLabel={(n) => t("collectionsSelected", { count: n })}
            />
            <p className="text-muted-foreground text-[11px]">
              {grantPicked ? t("collectionsFromGrantHint") : t("collectionsHint")}
            </p>
          </div>
        )}

        {/* Matchningsnivå is an authoring-time technicality with a correct
            default; it lives behind Avancerat so the main flow stays
            service + name. */}
        <Collapsible>
          <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group flex items-center gap-1 text-[11px] tracking-wide uppercase">
            <ChevronRight className="size-3 transition-transform group-data-[panel-open]:rotate-90" />
            {t("advanced")}
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-3 pt-2">
            <div className="grid gap-2">
              <Label htmlFor="set-grain">{t("grainLabel")}</Label>
              <Select value={matchGrain} onValueChange={(v) => v && setMatchGrain(v as MatchGrain)}>
                <SelectTrigger id="set-grain" className="w-full">
                  {/* Base UI Select.Value renders the raw value — map it to the label. */}
                  <SelectValue>{(value: unknown) => t(`grain.${value as MatchGrain}`)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="document">{t("grain.document")}</SelectItem>
                  <SelectItem value="chunk">{t("grain.chunk")}</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-[11px]">{t(`grainHint.${matchGrain}`)}</p>
            </div>
          </CollapsibleContent>
        </Collapsible>

        <div className="grid gap-2">
          <Label htmlFor="set-description">{t("descriptionLabel")}</Label>
          <Textarea
            id="set-description"
            rows={2}
            placeholder={t("descriptionPlaceholder")}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </FormDialog>
    </>
  );
}
