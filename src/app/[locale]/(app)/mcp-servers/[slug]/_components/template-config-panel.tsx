"use client";

import type React from "react";
import { Fragment, useState } from "react";
import { toast } from "sonner";
import { Database, Pencil, Server, Settings2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { updateServerParametersAction } from "@/app/actions/mcp-templates";
import type { TemplateForUi } from "@/app/actions/mcp-templates";
import {
  ParamField,
  ParamFieldGroup,
  ParamLabel,
  ParamValue,
  ParamValueDisplay,
  groupParameterEntries,
  visibleParameterEntries,
  type CollectionOption,
  type CompletionModelOption,
  type EmbeddingModelOption,
  type ParamGroup,
} from "../../_components/param-fields";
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

  const groups = groupParameterEntries(
    visibleParameterEntries(Object.entries(template.parameters), parameterValues),
  );
  const collectionGroups = groups.filter((g) => g.decl.type === "collection_list");
  const settingGroups = groups.filter((g) => g.decl.type !== "collection_list");

  // A toggle that is on and reveals dependents distorts a multi-column grid (its
  // height dwarfs sibling pills), so it gets its own full-width block. Every
  // other setting is a "leaf" that packs into a tight, top-aligned 2-col grid.
  const isExpanded = (g: ParamGroup) =>
    g.decl.type === "boolean" && parameterValues[g.key] === true && g.dependents.length > 0;
  const leafGroups = settingGroups.filter((g) => !isExpanded(g));
  const expandedGroups = settingGroups.filter(isExpanded);

  const valueProps = { collections, embeddingModels, completionModels };

  // Build an ordered list of card sections and join them with a single uniform
  // divider, so dividers never double up regardless of which sections exist.
  const sections: React.ReactNode[] = [];
  if (collectionGroups.length > 0) {
    sections.push(
      <div key="collections" className="grid gap-3">
        {collectionGroups.map((group) => (
          <ParamValueDisplay
            key={group.key}
            templateId={template.id}
            paramKey={group.key}
            decl={group.decl}
            value={parameterValues[group.key]}
            {...valueProps}
          />
        ))}
      </div>,
    );
  }
  if (leafGroups.length > 0) {
    sections.push(
      <div key="leaves" className="grid items-start gap-x-6 gap-y-4 sm:grid-cols-2">
        {leafGroups.map((group) => (
          <ParamValueDisplay
            key={group.key}
            templateId={template.id}
            paramKey={group.key}
            decl={group.decl}
            value={parameterValues[group.key]}
            {...valueProps}
          />
        ))}
      </div>,
    );
  }
  for (const group of expandedGroups) {
    sections.push(
      <ConfigGroupBlock
        key={group.key}
        group={group}
        templateId={template.id}
        parameterValues={parameterValues}
        {...valueProps}
      />,
    );
  }

  // Nothing to configure (e.g. the management template has no parameters) →
  // render nothing rather than an empty card with a dead Edit button.
  if (sections.length === 0) return null;

  return (
    <div className="grid gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          <Pencil className="size-3" /> {tCommon("edit")}
        </Button>
      </div>
      <Card className="grid gap-4 px-4 py-3">
        {sections.map((section, i) => (
          <Fragment key={i}>
            {i > 0 ? <div className="border-border-subtle border-t" /> : null}
            {section}
          </Fragment>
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

/**
 * Full-width block for a boolean controller that is on and reveals dependents.
 * The controller renders as a label-left / value-right header; its dependents
 * sit below in an indented `label → value` definition grid whose value column
 * aligns across rows. Kept out of the leaf grid so its height never stretches
 * sibling settings.
 */
function ConfigGroupBlock({
  group,
  templateId,
  parameterValues,
  collections,
  embeddingModels,
  completionModels,
}: {
  group: ParamGroup;
  templateId: string;
  parameterValues: Record<string, unknown>;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
}) {
  const valueProps = { templateId, collections, embeddingModels, completionModels };
  return (
    <div className="grid gap-3">
      <div className="flex items-baseline justify-between gap-4">
        <ParamLabel templateId={templateId} paramKey={group.key} decl={group.decl} />
        <ParamValue
          paramKey={group.key}
          decl={group.decl}
          value={parameterValues[group.key]}
          {...valueProps}
        />
      </div>
      <div className="border-border ml-[7px] grid grid-cols-[max-content_1fr] items-baseline gap-x-4 gap-y-2 border-l pl-4">
        {group.dependents.map(([key, decl]) => (
          <Fragment key={key}>
            <ParamLabel templateId={templateId} paramKey={key} decl={decl} />
            <ParamValue paramKey={key} decl={decl} value={parameterValues[key]} {...valueProps} />
          </Fragment>
        ))}
      </div>
    </div>
  );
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
  // Hide derived-from-collections fields once collections are selected — the
  // model follows the collections, so there's nothing to pick. Reactive to
  // `values` so the field appears/disappears as collections change.
  const parameterEntries = visibleParameterEntries(Object.entries(template.parameters), values).map(
    ([key, decl]) => ({
      key,
      decl,
      operatorDecl: withTemplateParameterOperatorCopy(tParameter, template.id, key, decl),
    }),
  );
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
                  <ParamField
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
                {groupParameterEntries(settingsEntries.map(({ key, decl }) => [key, decl])).map(
                  (group) => (
                    <ParamFieldGroup
                      key={group.key}
                      group={group}
                      templateId={template.id}
                      values={values}
                      collections={collections}
                      embeddingModels={embeddingModels}
                      completionModels={completionModels}
                      onParamChange={setParamValue}
                    />
                  ),
                )}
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
