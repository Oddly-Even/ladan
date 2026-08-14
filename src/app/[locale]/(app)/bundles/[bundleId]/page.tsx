import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { loadBundleAction } from "@/app/actions/bundles";
import { cleanUpdates, reviewQueue } from "@/lib/bundles/diff";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { BundleResourceState } from "@/lib/bundles/types";
import { RemoveBundleButton } from "../_components/remove-bundle-button";
import { UpdatePanel } from "../_components/update-panel";

export const dynamic = "force-dynamic";

type Params = Promise<{ bundleId: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { bundleId } = await params;
  await requireCan("manage", "Bundle");
  const detail = await loadBundleAction({ bundleId });
  const t = await getTranslations("Bundles");
  return { title: detail ? detail.bundle.name : t("title") };
}

const STATE_TONE: Record<BundleResourceState, StatusTone> = {
  managed: "positive",
  modified: "warning",
  declined: "neutral",
  removed: "neutral",
  detached: "neutral",
};

export default async function BundleDetailPage({ params }: { params: Params }) {
  await requireCan("manage", "Bundle");
  const { bundleId } = await params;
  const [detail, t, format] = await Promise.all([
    loadBundleAction({ bundleId }),
    getTranslations("Bundles"),
    getFormatter(),
  ]);
  if (!detail) notFound();

  const { bundle, resources, drift } = detail;
  const conflicts = drift ? reviewQueue(drift) : [];
  const clean = drift ? cleanUpdates(drift) : [];

  return (
    <div className="grid gap-8">
      <PageHeader
        backHref="/bundles"
        backLabel={t("title")}
        eyebrow={bundle.key}
        title={bundle.name}
        subtitle={bundle.description}
        action={<RemoveBundleButton bundleId={bundle.id} bundleName={bundle.name} />}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Badge variant="outline" className="font-mono text-[11px]">
          {bundle.installedVersion}
        </Badge>
        {bundle.signatureState === "verified" ? (
          <StatusBadge tone="positive">{t("signature.verified")}</StatusBadge>
        ) : (
          <StatusBadge tone="warning">{t("signature.unverifiedInstalled")}</StatusBadge>
        )}
        <span className="text-muted-foreground text-xs">
          {t("publisher", { name: bundle.publisherName })}
        </span>
        <span className="text-muted-foreground text-xs">
          {t("installedAt", { date: format.dateTime(bundle.installedAt, { dateStyle: "medium" }) })}
        </span>
      </div>

      <section className="grid gap-3">
        <h2 className="text-foreground text-[15px] font-semibold tracking-[-0.01em]">
          {t("content.title")}
        </h2>
        <div className="grid gap-3 md:grid-cols-2">
          {bundle.installedManifest.groups.map((group) => {
            const members = resources.filter((r) => r.groupKey === group.key);
            const applied = members.filter((r) => r.state !== "declined");
            const kinds = new Map<string, number>();
            for (const r of applied) kinds.set(r.kind, (kinds.get(r.kind) ?? 0) + 1);
            return (
              <Card key={group.key}>
                <CardContent className="grid gap-2 pt-6">
                  <div className="flex items-center gap-2">
                    <span className="text-foreground text-sm font-medium">{group.name}</span>
                    {applied.length === 0 ? (
                      <StatusBadge tone="neutral" className="ml-auto">
                        {t("content.declined")}
                      </StatusBadge>
                    ) : null}
                  </div>
                  {group.description ? (
                    <p className="text-muted-foreground text-[13px]">{group.description}</p>
                  ) : null}
                  <ul className="text-fg-2 grid gap-0.5 text-[13px]">
                    {[...kinds]
                      .sort(([a], [b]) => (a < b ? -1 : 1))
                      .map(([kind, count]) => (
                        <li key={kind}>{t(`resources.kinds.${kind}`, { count })}</li>
                      ))}
                  </ul>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </section>

      {drift ? (
        <UpdatePanel
          bundleId={bundle.id}
          fromVersion={drift.fromVersion}
          toVersion={drift.toVersion}
          cleanCount={clean.length}
          conflicts={conflicts.map((c) => ({
            resourceKey: c.resourceKey,
            kind: c.kind,
            title: c.title,
            upstream: c.upstream,
            local: c.local,
          }))}
          obsolete={drift.resources
            .filter((r) => r.outcome === "obsolete")
            .map((r) => ({ resourceKey: r.resourceKey, title: r.title, pristine: r.pristine }))}
          restorable={drift.resources
            .filter((r) => r.outcome === "restorable")
            .map((r) => ({ resourceKey: r.resourceKey, title: r.title }))}
        />
      ) : null}

      <section className="grid gap-3">
        <h2 className="text-foreground text-[15px] font-semibold tracking-[-0.01em]">
          {t("resources.title")}
        </h2>
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("resources.name")}</TableHead>
                  <TableHead>{t("resources.kind")}</TableHead>
                  <TableHead>{t("resources.group")}</TableHead>
                  <TableHead>{t("resources.state")}</TableHead>
                  <TableHead>{t("resources.version")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {resources.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">{r.title}</TableCell>
                    <TableCell className="text-muted-foreground font-mono text-xs">
                      {r.kind}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-xs">{r.groupKey}</TableCell>
                    <TableCell>
                      <StatusBadge tone={STATE_TONE[r.state]}>
                        {t(`resources.states.${r.state}`)}
                      </StatusBadge>
                    </TableCell>
                    <TableCell className="text-muted-foreground font-mono text-xs">
                      {r.appliedVersion ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
