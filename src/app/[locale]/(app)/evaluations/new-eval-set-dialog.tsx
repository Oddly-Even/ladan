"use client";

import { useMemo, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SelectableList, type SelectableItem } from "@/components/ui/selectable-list";
import { NewApiKeyDialog } from "@/app/[locale]/(app)/api-keys/new-api-key-dialog";
import type { CollectionOption } from "@/app/[locale]/(app)/api-keys/_components/scope-fields";
import type { EvalSetGrantOption } from "@/lib/eval/arm-options";
import type { EvalCollectionOption } from "@/lib/eval/store";
import type { MatchGrain } from "@/lib/eval/types";
import { createEvalSetAction, listEvalGrantOptionsAction } from "@/app/actions/evaluations";

const MANUAL = "__manual__";

export function NewEvalSetDialog({
  collections,
  grants: initialGrants,
  apiKeyCollections,
  openButtonLabel,
}: {
  collections: EvalCollectionOption[];
  grants: EvalSetGrantOption[];
  /** For the embedded "New grant" dialog. */
  apiKeyCollections: CollectionOption[];
  openButtonLabel: string;
}) {
  const router = useRouter();
  const t = useTranslations("Evaluations.newSetDialog");
  const tCommon = useTranslations("Common");
  const [open, setOpen] = useState(false);
  const [grants, setGrants] = useState(initialGrants);
  const [grantChoice, setGrantChoice] = useState<string>(MANUAL);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [matchGrain, setMatchGrain] = useState<MatchGrain>("document");
  const [submitting, setSubmitting] = useState(false);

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
    if (v === MANUAL) return; // keep the current manual selection
    const grant = grants.find((g) => g.id === v);
    if (grant) setSelected(new Set(collectionsForGrant(grant)));
  }

  async function onGrantCreated(id: string) {
    const fresh = await listEvalGrantOptionsAction();
    setGrants(fresh);
    setGrantChoice(id);
    const grant = fresh.find((g) => g.id === id);
    if (grant) setSelected(new Set(collectionsForGrant(grant)));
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
    setTimeout(() => {
      setGrantChoice(MANUAL);
      setName("");
      setDescription("");
      setSelected(new Set());
      setMatchGrain("document");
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
      router.push(`/evaluations/${created.id}`);
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastError"));
    } finally {
      setSubmitting(false);
    }
  }

  const grantPicked = grantChoice !== MANUAL;

  // Service-backed grants are the DEFAULT source: opening the dialog
  // pre-selects the first service so the set derives its channel grant and
  // collections; "manual" and standalone grants stay one click away.
  function openDialog() {
    const firstService = grants.find((g) => g.service);
    if (firstService && grantChoice === MANUAL) chooseGrant(firstService.id);
    setOpen(true);
  }

  return (
    <>
      <Button onClick={openDialog} disabled={collections.length === 0}>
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
          <Label htmlFor="set-name">{t("nameLabel")}</Label>
          <Input
            id="set-name"
            required
            placeholder={t("namePlaceholder")}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="set-grant">{t("grantLabel")}</Label>
            <NewApiKeyDialog
              collections={apiKeyCollections}
              onCreated={onGrantCreated}
              triggerLabel={t("newGrant")}
              triggerSize="sm"
              triggerVariant="secondary"
            />
          </div>
          <Select value={grantChoice} onValueChange={(v) => v && chooseGrant(v)}>
            <SelectTrigger id="set-grant" className="w-full">
              {/* Base UI Select.Value renders the raw value — map it to the label. */}
              <SelectValue>
                {(value: unknown) => {
                  if (value === MANUAL || !value) return t("grantManual");
                  const grant = grants.find((g) => g.id === value);
                  if (!grant) return t("grantManual");
                  return grant.service
                    ? t("serviceOptionLabel", { service: grant.service.name })
                    : grant.name;
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {/* Services first: evaluating an operator-facing service is the
                  default framing; its channel grant + collections are derived. */}
              {grants
                .filter((g) => g.service)
                .map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {t("serviceOptionLabel", { service: g.service!.name })}
                  </SelectItem>
                ))}
              <SelectItem value={MANUAL}>{t("grantManual")}</SelectItem>
              {grants
                .filter((g) => !g.service)
                .map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-[11px]">{t("grantHint")}</p>
        </div>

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
