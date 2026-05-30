"use client";

import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Database, Pencil, Server, Settings2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link, useRouter } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { MunicipalityCombobox } from "@/components/ui/municipality-combobox";
import { updateServerParametersAction } from "@/app/actions/mcp-templates";
import { RerankModelSingleField } from "@/app/[locale]/(app)/mcp-servers/_components/rerank-model-single-field";
import {
  useModelAvailability,
  deepRetrieveGate,
} from "@/app/[locale]/(app)/mcp-servers/_components/use-model-availability";
import { ModelSelect } from "@/app/[locale]/(app)/mcp-servers/_components/model-select";
import type { TemplateForUi } from "@/app/actions/mcp-templates";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import type {
  CollectionOption,
  CompletionModelOption,
  EmbeddingModelOption,
} from "../../_components/template-picker-dialog";
import {
  getTemplateOperatorCopy,
  withTemplateParameterOperatorCopy,
} from "../../_components/template-operator-copy";

type EditConfigSection = "collections" | "settings";

/**
 * Read-only view of a template-backed server's configuration, with an
 * Edit affordance that re-uses the same parameter form as the create flow.
 *
 * The tools list rendered below this panel comes from the (server-side)
 * template materialization, so it always reflects the current
 * `parameter_values` — operators don't get a stale view.
 */
export function TemplateConfigPanel({
  serverSlug,
  template,
  parameterValues,
  collections,
  embeddingModels,
  completionModels,
}: {
  serverSlug: string;
  template: TemplateForUi;
  parameterValues: Record<string, unknown>;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
}) {
  const t = useTranslations("McpServers.templateConfig");
  const tCommon = useTranslations("Common");
  const [editing, setEditing] = useState(false);

  return (
    <div className="grid gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          <Pencil className="size-3" /> {tCommon("edit")}
        </Button>
      </div>
      <Card className="grid gap-3 px-4 py-3">
        {Object.entries(template.parameters).map(([key, decl]) => (
          <ParameterValueDisplay
            key={key}
            templateId={template.id}
            paramKey={key}
            decl={decl}
            value={parameterValues[key]}
            collections={collections}
            embeddingModels={embeddingModels}
            completionModels={completionModels}
          />
        ))}
      </Card>

      <EditDialog
        open={editing}
        onOpenChange={setEditing}
        serverSlug={serverSlug}
        template={template}
        parameterValues={parameterValues}
        collections={collections}
        embeddingModels={embeddingModels}
        completionModels={completionModels}
      />
    </div>
  );
}

function ParameterValueDisplay({
  templateId,
  paramKey,
  decl,
  value,
  collections,
  embeddingModels,
  completionModels,
}: {
  templateId: string;
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
}) {
  const t = useTranslations("McpServers.templateConfig");
  const tParameter = useTranslations("McpServers.templateParameters");
  const operatorDecl = withTemplateParameterOperatorCopy(tParameter, templateId, paramKey, decl);
  const rawLabelMatchesKey = decl.label.toLowerCase().replaceAll(" ", "_") === paramKey;
  return (
    <div className="grid gap-1">
      <div className="flex items-baseline gap-2">
        <span className="text-muted-foreground text-[11px] tracking-wide uppercase">
          {operatorDecl.label}
        </span>
        {!rawLabelMatchesKey && (
          <code className="text-muted-foreground font-mono text-[10px]">{paramKey}</code>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {renderValue(t, operatorDecl, value, collections, embeddingModels, completionModels)}
      </div>
    </div>
  );
}

function renderValue(
  t: ReturnType<typeof useTranslations<"McpServers.templateConfig">>,
  decl: McpTemplateParameter,
  value: unknown,
  collections: CollectionOption[],
  embeddingModels: EmbeddingModelOption[],
  completionModels: CompletionModelOption[],
): React.ReactNode {
  if (value === undefined || value === null || value === "") {
    return <span className="text-muted-foreground text-[12px] italic">{t("notSet")}</span>;
  }
  switch (decl.type) {
    case "collection_list": {
      const slugs = Array.isArray(value) ? (value as string[]) : [];
      if (slugs.length === 0)
        return <span className="text-muted-foreground text-[12px] italic">{t("none")}</span>;
      return slugs.map((slug) => {
        const c = collections.find((x) => x.slug === slug);
        return (
          <Link key={slug} href={`/collections/${slug}`}>
            <Badge
              variant="soft"
              className="hover:bg-accent font-mono text-[11px] transition-colors"
            >
              {c?.name ?? slug}
            </Badge>
          </Link>
        );
      });
    }
    case "collection_single": {
      const slug = typeof value === "string" ? value : null;
      if (!slug)
        return <span className="text-muted-foreground text-[12px] italic">{t("notSet")}</span>;
      const c = collections.find((x) => x.slug === slug);
      return (
        <Link href={`/collections/${slug}`}>
          <Badge
            variant="soft"
            className="hover:bg-brand-muted/80 font-mono text-[11px] hover:underline"
          >
            {c?.name ?? slug}
          </Badge>
        </Link>
      );
    }
    case "embedding_model_single": {
      const id = typeof value === "string" ? value : "";
      const m = embeddingModels.find((x) => x.id === id);
      return m ? (
        <span className="text-[12px]">
          <span className="font-medium">{m.name}</span>{" "}
          <span className="text-muted-foreground font-mono text-[11px]">({m.dim}d)</span>
        </span>
      ) : (
        <span className="text-destructive font-mono text-[11px]">{t("unknownId", { id })}</span>
      );
    }
    case "completion_model_single": {
      const id = typeof value === "string" ? value : "";
      const m = completionModels.find((x) => x.id === id);
      return m ? (
        <span className="text-[12px] font-medium">{m.name}</span>
      ) : (
        <span className="text-destructive font-mono text-[11px]">{t("unknownId", { id })}</span>
      );
    }
    case "rerank_model_single": {
      // rerank options aren't prop-threaded here (self-fetched in the editor),
      // so show a presence indicator rather than resolving the name.
      const id = typeof value === "string" ? value : "";
      return id ? (
        <span className="text-[12px]">{t("rerankSet")}</span>
      ) : (
        <span className="text-muted-foreground text-[12px] italic">{t("notSet")}</span>
      );
    }
    case "string":
    case "municipality":
      return (
        <span className="text-[12px]">
          {typeof value === "string" && value.length > 0 ? (
            value
          ) : (
            <span className="text-muted-foreground italic">{t("notSet")}</span>
          )}
        </span>
      );
    case "number":
    case "boolean":
      return <code className="font-mono text-[12px]">{String(value)}</code>;
    default:
      return <code className="font-mono text-[12px]">{JSON.stringify(value)}</code>;
  }
}

function EditDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverSlug: string;
  template: TemplateForUi;
  parameterValues: Record<string, unknown>;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
}) {
  // Mount the form only while open so each opening starts from the latest
  // parameterValues prop — no Effect-driven reset needed.
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="flex h-[min(90vh,780px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-5xl">
        {props.open ? <EditDialogForm {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function EditDialogForm({
  onOpenChange,
  serverSlug,
  template,
  parameterValues,
  collections,
  embeddingModels,
  completionModels,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverSlug: string;
  template: TemplateForUi;
  parameterValues: Record<string, unknown>;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
}) {
  const t = useTranslations("McpServers.templateConfig");
  const tCommon = useTranslations("Common");
  const tParameter = useTranslations("McpServers.templateParameters");
  const tPicker = useTranslations("McpServers.templatePicker");
  const router = useRouter();
  const [values, setValues] = useState<Record<string, unknown>>(parameterValues);
  const [submitting, setSubmitting] = useState(false);
  const parameterEntries = Object.entries(template.parameters).map(([key, decl]) => ({
    key,
    decl,
    operatorDecl: withTemplateParameterOperatorCopy(tParameter, template.id, key, decl),
  }));
  const collectionEntries = parameterEntries.filter(({ operatorDecl }) => {
    return operatorDecl.type === "collection_list";
  });
  const settingsEntries = parameterEntries.filter(({ operatorDecl }) => {
    return operatorDecl.type !== "collection_list";
  });
  const [activeSection, setActiveSection] = useState<EditConfigSection>(() =>
    collectionEntries.length > 0 ? "collections" : "settings",
  );
  const templateCopy = getTemplateOperatorCopy(tPicker, template);
  const collectionNavTitle = collectionEntries[0]?.operatorDecl.label ?? t("collectionsNavTitle");
  const selectedCollectionCount = collectionEntries.reduce((count, { key }) => {
    const value = values[key];
    return count + (Array.isArray(value) ? value.length : 0);
  }, 0);

  function setParamValue(paramKey: string, value: unknown) {
    setValues((prev) => ({ ...prev, [paramKey]: value }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await updateServerParametersAction(serverSlug, { parameterValues: values });
      toast.success(t("toastUpdated"));
      router.refresh();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastUpdateFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="grid min-h-0 flex-1 md:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="bg-surface-2/55 border-border flex min-h-0 flex-col gap-5 border-b p-5 md:border-r md:border-b-0">
        <div className="grid gap-2 pr-8 md:pr-0">
          <div className="bg-background ring-border flex size-9 items-center justify-center rounded-lg ring-1">
            <Server className="text-brand size-4" />
          </div>
          <div className="grid gap-1">
            <div className="font-heading text-base leading-tight font-medium">
              {templateCopy.name}
            </div>
            <p className="text-muted-foreground text-xs leading-relaxed">
              {templateCopy.description}
            </p>
          </div>
        </div>

        <EditConfigRail
          activeSection={activeSection}
          onSectionSelect={setActiveSection}
          collectionTitle={collectionNavTitle}
          collectionCount={selectedCollectionCount}
          showCollections={collectionEntries.length > 0}
        />

        <div className="border-border bg-background/70 mt-auto hidden rounded-lg border p-3 md:grid md:gap-2">
          <div className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase">
            {t("title")}
          </div>
          <div className="grid min-w-0 gap-1">
            <div className="truncate text-sm font-medium">{serverSlug}</div>
            <code className="text-muted-foreground truncate font-mono text-[11px]">
              {template.id}
            </code>
          </div>
        </div>
      </aside>

      <form onSubmit={onSubmit} className="grid min-h-0 grid-rows-[1fr_auto]">
        <div
          className={cn(
            "min-h-0 px-5 py-5 md:px-7 md:py-6",
            activeSection === "collections" ? "overflow-hidden" : "overflow-y-auto",
          )}
        >
          <div
            className={cn(
              "grid min-h-0 gap-6",
              // Collections needs to fill the panel (the picker list scrolls);
              // the settings list is content-height and packs to the top.
              activeSection === "collections"
                ? "h-full grid-rows-[auto_minmax(0,1fr)]"
                : "content-start",
            )}
          >
            <DialogHeader className="pr-8 md:pr-0">
              <DialogTitle>{t("dialogTitle")}</DialogTitle>
              <DialogDescription>{t("dialogDescription")}</DialogDescription>
            </DialogHeader>

            {activeSection === "collections" && collectionEntries.length > 0 ? (
              <section className="grid min-h-0 gap-4">
                {collectionEntries.map(({ key, decl }) => (
                  <EditField
                    key={key}
                    templateId={template.id}
                    paramKey={key}
                    decl={decl}
                    value={values[key]}
                    collections={collections}
                    embeddingModels={embeddingModels}
                    completionModels={completionModels}
                    fillAvailable
                    onChange={(v) => setParamValue(key, v)}
                  />
                ))}
              </section>
            ) : (
              <section className="grid gap-4">
                {settingsEntries.map(({ key, decl }) => (
                  <EditField
                    key={key}
                    templateId={template.id}
                    paramKey={key}
                    decl={decl}
                    value={values[key]}
                    collections={collections}
                    embeddingModels={embeddingModels}
                    completionModels={completionModels}
                    onChange={(v) => setParamValue(key, v)}
                  />
                ))}
              </section>
            )}
          </div>
        </div>

        <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? tCommon("saving") : tCommon("save")}
          </Button>
        </div>
      </form>
    </div>
  );
}

function EditConfigRail({
  activeSection,
  onSectionSelect,
  collectionTitle,
  collectionCount,
  showCollections,
}: {
  activeSection: EditConfigSection;
  onSectionSelect: (section: EditConfigSection) => void;
  collectionTitle: string;
  collectionCount: number;
  showCollections: boolean;
}) {
  const t = useTranslations("McpServers.templateConfig");
  const items: Array<{
    value: EditConfigSection;
    title: string;
    description: string;
    icon: typeof Database;
  }> = [
    ...(showCollections
      ? [
          {
            value: "collections" as const,
            title: collectionTitle,
            description: t("collectionsNavDescription", { count: collectionCount }),
            icon: Database,
          },
        ]
      : []),
    {
      value: "settings",
      title: t("settingsNavTitle"),
      description: t("settingsNavDescription"),
      icon: Settings2,
    },
  ];

  return (
    <nav aria-label={t("dialogSectionsAriaLabel")} className="grid gap-2">
      {items.map((item) => {
        const isActive = item.value === activeSection;
        const Icon = item.icon;
        return (
          <button
            key={item.value}
            type="button"
            onClick={() => onSectionSelect(item.value)}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "grid w-full grid-cols-[auto_1fr] gap-3 rounded-lg px-2 py-2 text-left transition-colors",
              "focus-visible:ring-brand-ring focus-visible:ring-[3px] focus-visible:outline-none",
              isActive ? "bg-background ring-border ring-1" : "hover:bg-background/70",
            )}
          >
            <span
              className={cn(
                "mt-0.5 flex size-6 items-center justify-center rounded-full border",
                isActive ? "border-brand text-brand" : "border-border-strong text-muted-foreground",
              )}
            >
              <Icon className="size-3.5" />
            </span>
            <span className="grid min-w-0 gap-0.5">
              <span className="text-sm font-medium">{item.title}</span>
              <span className="text-muted-foreground text-[11px] leading-snug">
                {item.description}
              </span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}

function EditField({
  templateId,
  paramKey,
  decl,
  value,
  collections,
  embeddingModels,
  completionModels,
  fillAvailable = false,
  onChange,
}: {
  templateId: string;
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
  fillAvailable?: boolean;
  onChange: (next: unknown) => void;
}) {
  const tParameter = useTranslations("McpServers.templateParameters");
  const operatorDecl = withTemplateParameterOperatorCopy(tParameter, templateId, paramKey, decl);
  const isDeepRetrieveToggle =
    operatorDecl.type === "boolean" && paramKey === "enable_deep_retrieve";
  const availability = useModelAvailability(isDeepRetrieveToggle);

  switch (operatorDecl.type) {
    case "collection_list":
      return (
        <CollectionListEdit
          paramKey={paramKey}
          decl={operatorDecl}
          value={Array.isArray(value) ? (value as string[]) : []}
          collections={collections}
          fillAvailable={fillAvailable}
          onChange={onChange}
        />
      );
    case "collection_single":
      return (
        <CollectionSingleEdit
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : null}
          collections={collections}
          onChange={onChange}
        />
      );
    case "embedding_model_single":
      return (
        <ModelSelectEdit
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : ""}
          options={embeddingModels.map((m) => ({
            id: m.id,
            label: `${m.name} (${m.dim}d)`,
          }))}
          emptyMessageKey="noEmbeddingModels"
          onChange={onChange}
        />
      );
    case "completion_model_single":
      return (
        <ModelSelectEdit
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : ""}
          options={completionModels.map((m) => ({
            id: m.id,
            label: m.name,
          }))}
          emptyMessageKey="noCompletionModels"
          onChange={onChange}
        />
      );
    case "rerank_model_single":
      return (
        <RerankModelSingleField
          decl={operatorDecl}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
        />
      );
    case "string":
      return (
        <StringEdit
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : (operatorDecl.defaultValue ?? "")}
          onChange={onChange}
        />
      );
    case "municipality":
      return (
        <MunicipalityEdit
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
        />
      );
    case "number":
      return (
        <NumberEdit
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "number" ? value : undefined}
          onChange={onChange}
        />
      );
    case "boolean": {
      // deep_retrieve needs both a judge (completion) model and a rerank
      // model — block enabling it until both are registered.
      const gate = deepRetrieveGate(isDeepRetrieveToggle, availability);
      const hint =
        gate.reason === "completion"
          ? tParameter("deepRetrieveNeedsModel")
          : gate.reason === "rerank"
            ? tParameter("deepRetrieveNeedsRerank")
            : undefined;
      return (
        <BooleanEdit
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "boolean" ? value : (operatorDecl.defaultValue ?? false)}
          onChange={onChange}
          disabled={gate.disabled}
          disabledHint={hint}
        />
      );
    }
    default:
      return <UnsupportedParam type={(decl as { type: string }).type} />;
  }
}

function UnsupportedParam({ type }: { type: string }) {
  const t = useTranslations("McpServers.templateConfig");
  return (
    <p className="text-destructive text-[12px]">
      {t("unsupportedType")} <code>{type}</code>
    </p>
  );
}

function ModelSelectEdit({
  paramKey,
  decl,
  value,
  options,
  emptyMessageKey,
  onChange,
}: {
  paramKey: string;
  decl: McpTemplateParameter & { label: string; description?: string; required?: boolean };
  value: string;
  options: Array<{ id: string; label: string }>;
  emptyMessageKey: "noEmbeddingModels" | "noCompletionModels";
  onChange: (next: string) => void;
}) {
  const t = useTranslations("McpServers.templateConfig");
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={paramKey}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      {options.length === 0 ? (
        <p className="text-destructive text-[11px]">{t(emptyMessageKey)}</p>
      ) : (
        <ModelSelect
          id={paramKey}
          value={value}
          options={options}
          placeholder={t("selectPlaceholder")}
          required={decl.required ?? false}
          onChange={onChange}
        />
      )}
    </div>
  );
}

function StringEdit({
  paramKey,
  decl,
  value,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "string" }>;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={paramKey}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <Input
        id={paramKey}
        required={decl.required ?? false}
        pattern={decl.pattern}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={decl.defaultValue ?? ""}
      />
    </div>
  );
}

function NumberEdit({
  paramKey,
  decl,
  value,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "number" }>;
  value: number | undefined;
  onChange: (next: number | undefined) => void;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={paramKey}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <Input
        id={paramKey}
        type="number"
        required={decl.required ?? false}
        min={decl.min}
        max={decl.max}
        value={value === undefined ? "" : value}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === "") return onChange(undefined);
          const n = Number(raw);
          onChange(Number.isFinite(n) ? n : undefined);
        }}
        placeholder={decl.defaultValue !== undefined ? String(decl.defaultValue) : undefined}
      />
    </div>
  );
}

function BooleanEdit({
  paramKey,
  decl,
  value,
  onChange,
  disabled = false,
  disabledHint,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "boolean" }>;
  value: boolean;
  onChange: (next: boolean) => void;
  /** When true, the checkbox can't be toggled (e.g. a prerequisite is missing). */
  disabled?: boolean;
  /** Shown under the label to explain why the checkbox is disabled. */
  disabledHint?: string;
}) {
  const tWarn = useTranslations("McpServers.templateConfig.warnings");
  // Some boolean params (e.g. `skip_session_check`) loosen security guarantees;
  // surface a dedicated warning so operators can't miss the tradeoff.
  const warningKey = BOOLEAN_PARAM_WARNINGS[paramKey];
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 items-start gap-2">
        <Checkbox
          id={paramKey}
          checked={value}
          disabled={disabled}
          onCheckedChange={(next) => onChange(next === true)}
          className="mt-0.5"
        />
        <div className="grid min-w-0 gap-0.5">
          <Label htmlFor={paramKey} className="cursor-pointer">
            {decl.label}
          </Label>
          {decl.description ? (
            <p className="text-muted-foreground text-[11px] [overflow-wrap:anywhere]">
              {decl.description}
            </p>
          ) : null}
          {disabled && disabledHint ? (
            <p className="text-destructive text-[11px] [overflow-wrap:anywhere]">{disabledHint}</p>
          ) : null}
        </div>
      </div>
      {warningKey && value ? (
        <Alert variant="destructive" className="mt-1 min-w-0">
          <AlertTriangle />
          <AlertDescription className="[overflow-wrap:anywhere]">
            {tWarn(warningKey)}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

/**
 * Boolean parameter keys that warrant a security warning when enabled. The
 * value is the i18n key under `McpServers.templateConfig.warnings`.
 */
const BOOLEAN_PARAM_WARNINGS: Record<string, string> = {
  skip_session_check: "skipSessionCheck",
};

function CollectionListEdit({
  paramKey,
  decl,
  value,
  collections,
  fillAvailable = false,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "collection_list" }>;
  value: string[];
  collections: CollectionOption[];
  fillAvailable?: boolean;
  onChange: (next: string[]) => void;
}) {
  const t = useTranslations("McpServers.templatePicker.params");
  const selected = new Set(value);
  const pinnedModelId =
    selected.size === 0
      ? null
      : (collections.find((c) => selected.has(c.slug))?.embeddingModelId ?? null);

  function toggle(slug: string) {
    const next = new Set(selected);
    if (next.has(slug)) next.delete(slug);
    else next.add(slug);
    onChange([...next]);
  }

  return (
    <div
      className={cn(
        "grid min-w-0 gap-2",
        fillAvailable && "min-h-0 grid-rows-[auto_auto_minmax(0,1fr)_auto]",
      )}
    >
      <div className="flex items-baseline justify-between gap-3">
        <Label htmlFor={paramKey}>
          {decl.label}
          {decl.required ? <span className="text-destructive"> *</span> : null}
        </Label>
        {pinnedModelId ? (
          <span className="text-muted-foreground text-right text-[11px]">
            {t("pinnedTo")}{" "}
            <span className="font-mono">
              {collections.find((c) => c.embeddingModelId === pinnedModelId)?.modelName ?? ""}
            </span>
          </span>
        ) : null}
      </div>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <div
        className={cn(
          "border-border grid gap-1 overflow-y-auto rounded-md border p-1",
          fillAvailable ? "min-h-0" : "max-h-60",
        )}
      >
        {collections.length === 0 ? (
          <div className="text-muted-foreground py-6 text-center text-xs">{t("noCollections")}</div>
        ) : (
          collections.map((c) => {
            const isChecked = selected.has(c.slug);
            const incompatible =
              pinnedModelId !== null && c.embeddingModelId !== pinnedModelId && !isChecked;
            return (
              <label
                key={c.id}
                className={cn(
                  "flex items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                  incompatible
                    ? "cursor-not-allowed opacity-50"
                    : "hover:bg-surface-2 cursor-pointer",
                )}
                title={incompatible ? t("incompatibleCollectionTitle") : undefined}
              >
                <CheckboxPrimitive.Root
                  checked={isChecked}
                  disabled={incompatible}
                  onCheckedChange={() => toggle(c.slug)}
                  className={cn(
                    "border-border bg-background mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
                    "data-checked:border-brand data-checked:bg-brand",
                    "focus-visible:ring-brand-ring focus-visible:ring-[3px] focus-visible:outline-none",
                    incompatible && "pointer-events-none",
                  )}
                >
                  <CheckboxPrimitive.Indicator className="text-brand-foreground">
                    <Check className="size-3" strokeWidth={3} />
                  </CheckboxPrimitive.Indicator>
                </CheckboxPrimitive.Root>
                <div className="grid min-w-0 gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{c.name}</span>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {c.dim}d
                    </Badge>
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 font-mono text-[11px]">
                    <span>{c.slug}</span>
                    <span aria-hidden>·</span>
                    <span>{c.modelName}</span>
                  </div>
                </div>
              </label>
            );
          })
        )}
      </div>
      <p className="text-muted-foreground text-[11px]">
        {decl.minItems
          ? t("selectedCountMin", { count: selected.size, minItems: decl.minItems })
          : t("selectedCount", { count: selected.size })}
      </p>
    </div>
  );
}

function CollectionSingleEdit({
  paramKey,
  decl,
  value,
  collections,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "collection_single" }>;
  value: string | null;
  collections: CollectionOption[];
  onChange: (next: unknown) => void;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={paramKey}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <div className="border-border grid max-h-60 gap-1 overflow-y-auto rounded-md border p-1">
        {collections.map((c) => {
          const isChecked = value === c.slug;
          return (
            <label
              key={c.id}
              className={cn(
                "flex items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                "hover:bg-surface-2 cursor-pointer",
              )}
            >
              <input
                type="radio"
                name={`single-${paramKey}`}
                checked={isChecked}
                onChange={() => onChange(c.slug)}
                className="accent-brand mt-1 size-3.5 shrink-0"
              />
              <div className="grid min-w-0 gap-0.5">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium">{c.name}</span>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {c.dim}d
                  </Badge>
                </div>
                <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 font-mono text-[11px] leading-relaxed">
                  <span className="break-all">{c.slug}</span>
                  <span aria-hidden>·</span>
                  <span className="break-all">{c.modelName}</span>
                </div>
              </div>
            </label>
          );
        })}
      </div>
    </div>
  );
}

function MunicipalityEdit({
  paramKey,
  decl,
  value,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "municipality" }>;
  value: string;
  onChange: (next: unknown) => void;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={paramKey}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <MunicipalityCombobox
        id={paramKey}
        value={value}
        onChange={onChange}
        required={decl.required}
      />
    </div>
  );
}
