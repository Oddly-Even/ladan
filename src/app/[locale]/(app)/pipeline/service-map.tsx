import { ArrowRight, Blocks, Database, Library, PackageCheck, TerminalSquare } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import type { ServiceMapData, ServiceMapRow } from "@/lib/chain/flow-data";
import { LIFECYCLE_TONE } from "../services/_components/issue-content";

type PipelineT = Awaited<ReturnType<typeof getTranslations<"Pipeline">>>;
type ServicesT = Awaited<ReturnType<typeof getTranslations<"Services">>>;

/**
 * The service map. One card per knowledge service, and inside it the service's
 * own four-part anatomy — deliberately the SAME nouns its detail page uses, so
 * an operator who learns the vocabulary there recognises it here:
 *
 *   Inmatning → Beteende → Kanal → Destination
 *
 * The lifecycle, behavior-group, and channel-mode labels are read from the
 * `Services` namespace rather than restated here: shared strings, not merely
 * aligned ones, is what keeps the two surfaces from drifting apart.
 *
 * A collection-less service (attached files, open data) fills the Inmatning
 * column with its actual input path instead of rendering as a severed chain,
 * which is precisely what the old four-lane board could not express.
 *
 * `showRuntimeUrl` gates the runtime endpoint URL to operators who can manage
 * grants. The page is readable by every role, and the URL is the one field
 * here that is closer to plumbing than to structure.
 */
export async function ServiceMap({
  data,
  showRuntimeUrl,
}: {
  data: ServiceMapData;
  showRuntimeUrl: boolean;
}) {
  const [t, tServices] = await Promise.all([
    getTranslations("Pipeline"),
    getTranslations("Services"),
  ]);

  const noOrphans =
    data.orphans.spaces.length === 0 &&
    data.orphans.grants.length === 0 &&
    data.orphans.connections.length === 0;

  if (data.empty && noOrphans) {
    return (
      <Card className="px-5 py-8">
        <EmptyState
          icon={<Blocks className="size-5" strokeWidth={1.5} aria-hidden />}
          title={t("empty.title")}
          description={t("empty.body")}
        />
      </Card>
    );
  }

  return (
    <div className="grid gap-8">
      {data.services.length > 0 ? (
        <section aria-labelledby="service-map-title" className="grid gap-3">
          <div className="grid gap-0.5">
            <h2 id="service-map-title" className="text-[16px] font-semibold">
              {t("services.title")}
            </h2>
            <p className="text-muted-foreground text-[12px]">{t("services.lede")}</p>
          </div>
          <div className="grid gap-3">
            {data.services.map((service) => (
              <ServiceRow
                key={service.id}
                service={service}
                showRuntimeUrl={showRuntimeUrl}
                t={t}
                tServices={tServices}
              />
            ))}
          </div>
        </section>
      ) : null}

      <Orphans orphans={data.orphans} t={t} />
    </div>
  );
}

function ServiceRow({
  service,
  showRuntimeUrl,
  t,
  tServices,
}: {
  service: ServiceMapRow;
  showRuntimeUrl: boolean;
  t: PipelineT;
  tServices: ServicesT;
}) {
  const live = service.channels.filter((channel) => !channel.revoked);
  return (
    <Card padding="none" className="overflow-hidden">
      <div className="border-border-subtle bg-surface-2/40 flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
        <span className="flex min-w-0 flex-wrap items-center gap-2.5">
          <span className="truncate text-[14px] font-semibold tracking-[-0.005em]">
            {service.name}
          </span>
          <StatusBadge tone={LIFECYCLE_TONE[service.state]}>
            {tServices(`detail.readiness.${service.state}`)}
          </StatusBadge>
        </span>
        <Link
          href={`/services/${service.slug}`}
          className="text-brand hover:text-brand-strong focus-visible:ring-brand-ring inline-flex shrink-0 items-center gap-1 rounded-sm text-[12.5px] font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2"
        >
          {t("services.open")}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </div>

      {/* The chain. Four steps at xl, two at md, stacked on a phone — the arrow
          separators are decorative and only appear once the columns actually
          sit side by side. */}
      <div className="grid gap-x-7 gap-y-5 px-5 py-4 md:grid-cols-2 xl:grid-cols-4">
        <Step label={t("step.inputs")} first>
          {service.inputPaths.length === 0 ? (
            <Muted>{t("step.noInputs")}</Muted>
          ) : (
            <ul className="grid gap-1.5">
              {service.inputPaths.map((path) => (
                <li key={path} className="grid gap-0.5">
                  <IconLine icon={path === "durable" ? Library : Database}>
                    {t(`inputPath.${path}`)}
                  </IconLine>
                  {path === "durable" ? (
                    service.spaces.length > 0 ? (
                      <span className="text-muted-foreground pl-5 text-[11.5px] leading-snug">
                        {service.spaces
                          .map((s) => `${s.name} · ${t("sourceCount", { count: s.sourceCount })}`)
                          .join(" · ")}
                      </span>
                    ) : (
                      <span className="text-warning pl-5 text-[11.5px] leading-snug">
                        {t("step.missingKnowledge")}
                      </span>
                    )
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Step>

        <Step label={t("step.behavior")}>
          {service.behavior.length === 0 ? (
            <Muted>{t("step.noBehavior")}</Muted>
          ) : (
            <ul className="grid gap-1">
              {service.behavior.map((group) => (
                <li key={group} className="text-foreground text-[12.5px] leading-snug">
                  {tServices(`detail.behavior.group.${group}`)}
                </li>
              ))}
            </ul>
          )}
        </Step>

        <Step label={t("step.channels")}>
          {live.length === 0 ? (
            <Muted>{t("step.noChannels")}</Muted>
          ) : (
            <ul className="grid gap-1.5">
              {live.map((channel) => (
                <li key={channel.id} className="grid gap-0.5">
                  <IconLine icon={channel.mode === "direct_mcp" ? TerminalSquare : Blocks}>
                    {channel.label}
                  </IconLine>
                  <span className="text-muted-foreground pl-5 font-mono text-[10.5px] tracking-[0.06em] uppercase">
                    {tServices(`mode.short.${channel.mode}`)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Step>

        <Step label={t("step.destination")}>
          {live.length === 0 ? (
            <Muted>{t("step.noDestination")}</Muted>
          ) : (
            <ul className="grid gap-1.5">
              {live.map((channel) => (
                <li key={channel.id} className="grid gap-0.5 text-[12.5px] leading-snug">
                  <Destination
                    destination={channel.destination}
                    showRuntimeUrl={showRuntimeUrl}
                    t={t}
                  />
                </li>
              ))}
            </ul>
          )}
        </Step>
      </div>
    </Card>
  );
}

function Destination({
  destination,
  showRuntimeUrl,
  t,
}: {
  destination: ServiceMapRow["channels"][number]["destination"];
  showRuntimeUrl: boolean;
  t: PipelineT;
}) {
  if (destination.kind === "integration") {
    return (
      <>
        <span className="text-foreground truncate">{destination.destinationLabel}</span>
        <span className="text-muted-foreground text-[11.5px]">
          {destination.live
            ? destination.integrationLabel
            : t("destination.pendingIn", { integration: destination.integrationLabel })}
        </span>
      </>
    );
  }
  if (destination.kind === "runtime") {
    return (
      <>
        <span className="text-foreground">{t("destination.runtime")}</span>
        {showRuntimeUrl ? (
          <span className="text-muted-foreground truncate font-mono text-[11px]">
            {runtimeEndpointFor(destination.channelRef)}
          </span>
        ) : null}
      </>
    );
  }
  return <span className="text-muted-foreground">{t("destination.pending")}</span>;
}

/** One step of the chain. `first` suppresses the leading arrow separator. */
function Step({
  label,
  first = false,
  children,
}: {
  label: string;
  first?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="relative grid content-start gap-1.5">
      {!first ? (
        <ArrowRight
          aria-hidden
          className="text-faint absolute top-0.5 -left-4.5 hidden size-3.5 xl:block"
          strokeWidth={2}
        />
      ) : null}
      <span className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
        {label}
      </span>
      {children}
    </div>
  );
}

function IconLine({
  icon: Icon,
  children,
}: {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  children: React.ReactNode;
}) {
  return (
    <span className="text-foreground flex min-w-0 items-center gap-1.5 text-[12.5px] leading-snug">
      <Icon className="text-muted-foreground size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
      <span className="truncate">{children}</span>
    </span>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <span className="text-muted-foreground text-[12.5px] leading-snug">{children}</span>;
}

/**
 * What belongs to no service — the page's unique answer. Every other surface
 * shows objects that ARE in a service; only this one shows the remainder, and
 * that remainder is where forgotten configuration accumulates.
 */
function Orphans({ orphans, t }: { orphans: ServiceMapData["orphans"]; t: PipelineT }) {
  const total = orphans.spaces.length + orphans.grants.length + orphans.connections.length;
  return (
    <section aria-labelledby="service-map-orphans" className="grid gap-3">
      <div className="grid gap-0.5">
        <h2 id="service-map-orphans" className="text-[16px] font-semibold">
          {t("orphans.title")}
        </h2>
        <p className="text-muted-foreground text-[12px]">{t("orphans.lede")}</p>
      </div>
      {total === 0 ? (
        <Card className="px-5 py-4">
          <p className="text-muted-foreground text-[12.5px]">{t("orphans.none")}</p>
        </Card>
      ) : (
        <Card padding="none" className="divide-border-subtle grid divide-y">
          {orphans.spaces.length > 0 ? (
            <OrphanGroup
              icon={Library}
              label={t("orphans.spaces", { count: orphans.spaces.length })}
              hint={t("orphans.spacesHint")}
            >
              {orphans.spaces.map((space) => (
                <OrphanChip key={space.id} href={`/collections/${space.slug}`}>
                  {space.name}
                  <span className="text-muted-foreground">
                    {` · ${t("sourceCount", { count: space.sourceCount })}`}
                  </span>
                </OrphanChip>
              ))}
            </OrphanGroup>
          ) : null}
          {orphans.grants.length > 0 ? (
            <OrphanGroup
              icon={PackageCheck}
              label={t("orphans.grants", { count: orphans.grants.length })}
              hint={t("orphans.grantsHint")}
            >
              {orphans.grants.map((grant) => (
                <OrphanChip key={grant.id} href={`/api-keys/${grant.id}`}>
                  {grant.name}
                </OrphanChip>
              ))}
            </OrphanGroup>
          ) : null}
          {orphans.connections.length > 0 ? (
            <OrphanGroup
              icon={Blocks}
              label={t("orphans.connections", { count: orphans.connections.length })}
              hint={t("orphans.connectionsHint")}
            >
              {orphans.connections.map((conn) => (
                <OrphanChip key={conn.id} href={conn.hubHref}>
                  {conn.label}
                  <span className="text-muted-foreground">{` · ${conn.vendorLabel}`}</span>
                </OrphanChip>
              ))}
            </OrphanGroup>
          ) : null}
        </Card>
      )}
    </section>
  );
}

function OrphanGroup({
  icon: Icon,
  label,
  hint,
  children,
}: {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-2 px-5 py-3.5">
      <div className="grid gap-0.5">
        <span className="text-foreground flex items-center gap-2 text-[13px] font-medium">
          <Icon className="text-muted-foreground size-3.5" strokeWidth={1.75} aria-hidden />
          {label}
        </span>
        <span className="text-muted-foreground pl-5 text-[11.5px] leading-snug">{hint}</span>
      </div>
      <div className="flex flex-wrap gap-1.5 pl-5">{children}</div>
    </div>
  );
}

function OrphanChip({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="border-border bg-card hover:border-border-strong focus-visible:ring-brand-ring inline-flex max-w-full items-center rounded-md border px-2 py-1 text-[12px] transition-colors outline-none focus-visible:ring-[3px]"
    >
      <span className="truncate">{children}</span>
    </Link>
  );
}
