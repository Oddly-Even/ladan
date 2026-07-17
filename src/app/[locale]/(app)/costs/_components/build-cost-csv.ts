import "server-only";

import { CAP_SCOPE_ORDER, featureKeyForScope, type CapStatus } from "@/lib/usage/cost-caps";
import { FEATURE_GROUP_ORDER, FEATURE_KEYS } from "@/lib/usage/features";
import { surfaceLabel } from "@/lib/usage/access-labels";
import type { FeatureCostSummary, TotalCostSummary } from "@/lib/usage/summary";
import type { AccessAmount, AccessGrantRow } from "@/lib/usage/summary";
import type { FeatureSettingStatus } from "@/lib/usage/feature-settings";

type T = (key: string, values?: Record<string, string | number>) => string;

/** RFC-4180 cell escaping — quote when the value holds a comma, quote, or newline. */
function cell(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Locale-neutral amount for spreadsheets: dot decimal, no grouping. */
const amt = (n: number): string => n.toFixed(2);

/**
 * Builds the /costs CSV export — the three on-screen breakdown tables, one
 * section each. Amounts stay per-currency (Ladan never sums across currencies),
 * dot-decimal so any spreadsheet parses them. Pure server helper; the data is
 * the same summaries the page already rendered, so the file can't drift.
 */
export function buildCostCsv({
  t,
  periodLabel,
  rolling,
  feature,
  caps,
  settings,
  access,
}: {
  t: T;
  periodLabel: string;
  rolling: TotalCostSummary;
  feature: FeatureCostSummary;
  caps: CapStatus[];
  settings: FeatureSettingStatus[];
  access: {
    grants: AccessGrantRow[];
    internal: AccessAmount[];
    totalByCurrency: Map<string, number>;
  };
}): string {
  const lines: string[] = [];
  const row = (...cells: Array<string | number>) => lines.push(cells.map(cell).join(","));

  const capFor = (scope: string, currency: string) =>
    caps.find((c) => c.scope === scope && c.currency === currency)?.amount;

  row(t("page.title"), periodLabel);
  lines.push("");

  // Section 1 — per omfattning (rolling 30).
  row(`${t("heading")} (${t("rollingTag")})`);
  row(t("colScope"), "Valuta", t("colSpend"), t("colCap"));
  for (const a of rolling.totalsByCurrency) {
    const cap = capFor("total", a.currency);
    row(t("scope.total"), a.currency, amt(a.costTotal), cap !== undefined ? amt(cap) : "");
  }
  for (const scope of CAP_SCOPE_ORDER) {
    if (scope === "total") continue;
    const byCurrency = new Map<string, number>();
    for (const b of rolling.buckets) {
      if (b.modelKind !== scope) continue;
      byCurrency.set(b.currency, (byCurrency.get(b.currency) ?? 0) + b.costTotal);
    }
    for (const [currency, costTotal] of [...byCurrency.entries()].sort((x, y) => y[1] - x[1])) {
      const cap = capFor(scope, currency);
      row(t(`scope.${scope}`), currency, amt(costTotal), cap !== undefined ? amt(cap) : "");
    }
  }
  lines.push("");

  // Section 2 — per funktion (selected period).
  row(`${t("featureHeading")} (${periodLabel})`);
  row(t("colFeature"), "Valuta", t("colSpendPeriod"), t("colCap"), t("colEnabled"));
  const settingFor = new Map(settings.map((s) => [s.feature, s.enabled]));
  for (const f of FEATURE_GROUP_ORDER) {
    const cappable = (FEATURE_KEYS as readonly string[]).includes(f);
    const cap = cappable ? caps.find((c) => featureKeyForScope(c.scope) === f) : undefined;
    const on = cappable
      ? (settingFor.get(f as (typeof FEATURE_KEYS)[number]) ?? true)
        ? t("colEnabled")
        : t("featureOff")
      : t("alwaysOn");
    const byCurrency = feature.buckets
      .filter((b) => b.feature === f)
      .sort((x, y) => y.costTotal - x.costTotal);
    if (byCurrency.length === 0) {
      row(t(`feature.${f}`), "", "", cap ? amt(cap.amount) : "", on);
    } else {
      byCurrency.forEach((b, i) => {
        row(
          t(`feature.${f}`),
          b.currency,
          amt(b.costTotal),
          i === 0 && cap ? amt(cap.amount) : "",
          i === 0 ? on : "",
        );
      });
    }
  }
  lines.push("");

  // Section 3 — per åtkomst (rolling 30), with service attribution columns so
  // a spreadsheet can pivot spend per operator-facing service.
  row(`${t("grantHeading")} (${t("rollingTag")})`);
  row(
    t("colCredential"),
    t("colSurface"),
    t("csvServiceId"),
    t("csvServiceSlug"),
    t("csvServiceName"),
    t("csvChannel"),
    t("csvGrantId"),
    "Valuta",
    t("colSpend"),
    t("colShare"),
  );
  const accessRow = (
    credential: string,
    surface: string,
    service: { id: string; slug: string; name: string; channelLabel: string } | null,
    grantId: string,
    amounts: AccessAmount[],
  ) => {
    amounts.forEach((a, i) => {
      const denom = access.totalByCurrency.get(a.currency) ?? 0;
      const share = denom > 0 ? Math.round((a.costTotal / denom) * 100) : 0;
      row(
        i === 0 ? credential : "",
        i === 0 ? surface : "",
        i === 0 && service ? service.id : "",
        i === 0 && service ? service.slug : "",
        i === 0 && service ? service.name : "",
        i === 0 && service ? service.channelLabel : "",
        i === 0 ? grantId : "",
        a.currency,
        amt(a.costTotal),
        `${share}%`,
      );
    });
  };
  for (const g of access.grants) {
    const surf = surfaceLabel(g.surfaces);
    const name = g.name ?? t("grantDeleted");
    const credential = g.groupLabel ?? name;
    const surface = g.groupLabel ? [surf, name].filter(Boolean).join(" · ") : (surf ?? "");
    accessRow(
      credential,
      surface,
      g.service
        ? {
            id: g.service.id,
            slug: g.service.slug,
            name: g.service.name,
            channelLabel: g.service.channelLabel,
          }
        : null,
      g.apiKeyId,
      g.amounts,
    );
  }
  if (access.internal.length > 0) {
    accessRow(t("internalRow.title"), t("internalRow.surface"), null, "", access.internal);
  }

  return lines.join("\n") + "\n";
}
