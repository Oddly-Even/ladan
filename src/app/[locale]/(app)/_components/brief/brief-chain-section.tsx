import { ArrowRight, Check, RefreshCw } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { BriefSection, ChainStepKey, ChainStepState } from "@/lib/brief/types";

const INTRO_ORDER: ChainStepKey[] = ["sources", "space", "access", "tools"];

/**
 * Mode 01: the four chain concepts as numbered steps ("Så hänger det ihop") —
 * the next step gets the yellow marker. Mode 02: the same steps as a live
 * status list ("Kedjan just nu") with per-row state + right-aligned action.
 */
export async function BriefChainSection({
  section,
}: {
  section: Extract<BriefSection, { kind: "chainIntro" | "chainSteps" }>;
}) {
  // Node names come from the shared `Chain` vocabulary so the brief's steps
  // read identically to every chain strip; the per-step prose stays local.
  const [t, tChain] = await Promise.all([getTranslations("Brief.chain"), getTranslations("Chain")]);

  if (section.kind === "chainIntro") {
    return (
      <SectionShell heading={t("introHeading")}>
        <ol className="grid gap-[18px]">
          {INTRO_ORDER.map((key, idx) => {
            const isNext = key === section.nextStep;
            return (
              <li key={key} className="flex items-start gap-3.5">
                <span
                  className={cn(
                    "mt-px grid size-6 shrink-0 place-items-center rounded-full font-mono text-[11px] font-semibold",
                    isNext
                      ? "bg-warning-muted text-warning-strong"
                      : "bg-surface-2 text-muted-foreground border-border-soft border",
                  )}
                >
                  <span aria-hidden>{idx + 1}</span>
                  {/* Visually hidden text, not `aria-label` on a role-less
                   * span — most assistive tech ignores the latter. */}
                  {isNext ? <span className="sr-only">{t("next")}</span> : null}
                </span>
                <div className="grid gap-0.5">
                  <span className="text-foreground text-[14px] font-semibold">{tChain(key)}</span>
                  <span className="text-muted-foreground text-[13px] leading-[1.5]">
                    {t(`intro.${key}.desc`)}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      </SectionShell>
    );
  }

  return (
    <SectionShell heading={t("statusHeading")}>
      <ol className="grid gap-[18px]">
        {section.steps.map((step, idx) => (
          <li key={step.key} className="flex items-start gap-3.5">
            <StepMarker state={step.state} index={idx} stateLabel={t(`state.${step.state}`)} />
            <div className="grid min-w-0 flex-1 gap-0.5">
              <div className="flex items-baseline justify-between gap-3">
                <span
                  className={cn(
                    "text-[14px] font-semibold",
                    step.state === "todo" ? "text-muted-foreground" : "text-foreground",
                  )}
                >
                  {step.title}
                </span>
                {step.action ? (
                  <Link
                    href={step.action.href}
                    className="text-brand hover:text-brand-strong focus-visible:ring-brand-ring inline-flex shrink-0 items-center gap-1 rounded-sm text-[13px] font-medium outline-none focus-visible:ring-2"
                  >
                    {step.action.label}
                    <ArrowRight className="size-3.5" strokeWidth={1.75} aria-hidden />
                  </Link>
                ) : null}
              </div>
              {step.detail ? (
                <span className="text-muted-foreground text-[13px] leading-[1.5]">
                  {step.detail}
                </span>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </SectionShell>
  );
}

/**
 * The per-step state marker. Every variant carries a visually-hidden state
 * word: the visual difference is colour plus an `aria-hidden` glyph, so
 * without it a screen reader hears "Källa · Kolada assistent" with no way to
 * know the step is done (WCAG 1.4.1).
 */
function StepMarker({
  state,
  index,
  stateLabel,
}: {
  state: ChainStepState;
  index: number;
  stateLabel: string;
}) {
  const label = <span className="sr-only">{stateLabel}</span>;
  if (state === "done") {
    return (
      <span className="bg-primary text-primary-foreground mt-px grid size-6 shrink-0 place-items-center rounded-full">
        <Check className="size-3.5" strokeWidth={2.5} aria-hidden />
        {label}
      </span>
    );
  }
  if (state === "active") {
    // Neutral, not brand-muted: oxide-muted is the scope-chip surface, so
    // using it here made "in scope" and "in progress" look identical.
    return (
      <span className="bg-surface-2 text-fg-2 border-border-soft mt-px grid size-6 shrink-0 place-items-center rounded-full border">
        <RefreshCw
          className="size-3.5 motion-safe:animate-[spin_2.4s_linear_infinite]"
          strokeWidth={2}
          aria-hidden
        />
        {label}
      </span>
    );
  }
  return (
    <span
      className={cn(
        "mt-px grid size-6 shrink-0 place-items-center rounded-full font-mono text-[11px] font-semibold",
        state === "missing"
          ? "bg-warning-muted text-warning-strong"
          : "bg-surface-2 text-muted-foreground border-border-soft border",
      )}
    >
      <span aria-hidden>{index + 1}</span>
      {label}
    </span>
  );
}

/**
 * The brief's own sub-sections. `h3`, not `h2`: these live INSIDE the page's
 * "Sedan sist" section, and marking them as its peer made screen readers
 * announce the chain as a new top-level page section. One step down the ramp
 * from the section head above them, so subordination is visible as well as
 * semantic.
 */
export function SectionShell({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  const headingId = `brief-section-${slugify(heading)}`;
  return (
    <section
      aria-labelledby={headingId}
      className="border-border-subtle grid gap-[18px] border-t pt-6"
    >
      <h3 id={headingId} className="text-fg-2 text-[14px] font-semibold">
        {heading}
      </h3>
      {children}
    </section>
  );
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
