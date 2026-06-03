"use client";

import type React from "react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import { withTemplateParameterOperatorCopy } from "../template-operator-copy";
import type { CollectionOption, CompletionModelOption, EmbeddingModelOption } from "./types";

/**
 * The uppercase operator label for a parameter, plus its raw key in a code font
 * when the key differs from the label. Split out from `ParamValueDisplay` so the
 * config card can place a label and its value in separate layout slots (inline
 * header, definition-list row) as well as stacked.
 */
export function ParamLabel({
  templateId,
  paramKey,
  decl,
}: {
  templateId: string;
  paramKey: string;
  decl: McpTemplateParameter;
}) {
  const tParameter = useTranslations("McpServers.templateParameters");
  const operatorDecl = withTemplateParameterOperatorCopy(tParameter, templateId, paramKey, decl);
  const rawLabelMatchesKey = decl.label.toLowerCase().replaceAll(" ", "_") === paramKey;
  return (
    <div className="flex items-baseline gap-2">
      <span className="text-muted-foreground text-[11px] tracking-wide uppercase">
        {operatorDecl.label}
      </span>
      {!rawLabelMatchesKey && (
        <code className="text-muted-foreground font-mono text-[10px]">{paramKey}</code>
      )}
    </div>
  );
}

/**
 * The rendered value node for a single parameter, keyed on `decl.type` — the
 * value half of `ParamValueDisplay`, usable standalone.
 */
export function ParamValue({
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
  return (
    <div className="flex flex-wrap items-center gap-1">
      {renderValue(t, operatorDecl, value, collections, embeddingModels, completionModels)}
    </div>
  );
}

/**
 * Read-only renderer for a single template parameter value, keyed on
 * `decl.type`. The editable counterpart is `ParamField`. Used by the edit
 * panel's at-a-glance config card. Stacked composition of `ParamLabel` over
 * `ParamValue`.
 */
export function ParamValueDisplay(props: {
  templateId: string;
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
}) {
  return (
    <div className="grid gap-1">
      <ParamLabel templateId={props.templateId} paramKey={props.paramKey} decl={props.decl} />
      <ParamValue {...props} />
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
  // Booleans resolve before the generic not-set check: an unset toggle is
  // simply "off", so it renders the Av pill rather than "(ej satt)". A locked
  // toggle always shows its defaultValue (it can't be changed), so an old row
  // missing the key still reads "On".
  if (decl.type === "boolean") {
    const on = decl.locked ? decl.defaultValue !== false : value === true;
    return on ? (
      <Badge variant="success" className="gap-1.5 font-medium">
        <span className="bg-success size-1.5 rounded-full" />
        {t("on")}
      </Badge>
    ) : (
      <Badge variant="outline" className="text-muted-foreground gap-1.5 font-medium">
        <span className="bg-muted-foreground/60 size-1.5 rounded-full" />
        {t("off")}
      </Badge>
    );
  }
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
      return <code className="font-mono text-[12px]">{String(value)}</code>;
    default:
      return <code className="font-mono text-[12px]">{JSON.stringify(value)}</code>;
  }
}
