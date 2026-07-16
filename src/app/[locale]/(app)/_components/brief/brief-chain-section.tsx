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
                      ? "bg-warning-muted text-warning"
                      : "bg-surface-2 text-muted-foreground border-border-soft border",
                  )}
                  aria-label={isNext ? t("next") : undefined}
                >
                  {idx + 1}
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
            <StepMarker state={step.state} index={idx} />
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

function StepMarker({ state, index }: { state: ChainStepState; index: number }) {
  if (state === "done") {
    return (
      <span className="bg-primary text-primary-foreground mt-px grid size-6 shrink-0 place-items-center rounded-full">
        <Check className="size-3.5" strokeWidth={2.5} aria-hidden />
      </span>
    );
  }
  if (state === "active") {
    return (
      <span className="bg-brand-muted text-brand mt-px grid size-6 shrink-0 place-items-center rounded-full">
        <RefreshCw
          className="size-3.5 motion-safe:animate-[spin_2.4s_linear_infinite]"
          strokeWidth={2}
          aria-hidden
        />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "mt-px grid size-6 shrink-0 place-items-center rounded-full font-mono text-[11px] font-semibold",
        state === "missing"
          ? "bg-warning-muted text-warning"
          : "bg-surface-2 text-faint border-border-soft border",
      )}
    >
      {index + 1}
    </span>
  );
}

export function SectionShell({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-border-subtle grid gap-[18px] border-t pt-6">
      <h2 className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
        {heading}
      </h2>
      {children}
    </section>
  );
}
