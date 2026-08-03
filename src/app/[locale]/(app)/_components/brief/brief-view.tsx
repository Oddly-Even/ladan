import type { BriefModel } from "@/lib/brief/types";
import { BriefSegments } from "./brief-segments";
import { BriefActions } from "./brief-actions";
import { BriefChainSection } from "./brief-chain-section";
import { BriefGhostPreview } from "./brief-ghost-preview";
import { BriefQuestionList } from "./brief-question-list";
import { BriefFooter } from "./brief-footer";
import { BriefIndexingPoll } from "./brief-indexing-poll";

/**
 * Morgonbriefen as a compact section of the service-led Översikt ("Sedan
 * sist"): dateline → conclusion headline → ≤2 paragraphs → ≤3 actions →
 * phase section → quiet status footer. The page owns the h1 and the vertical
 * rhythm; the brief never fills the viewport or competes with the service
 * ledger — absent blocks collapse instead of reserving space, and the
 * composer drops the prose entirely when the ledger already carries it.
 */
export function BriefView({ model }: { model: BriefModel }) {
  return (
    // No wrapper measure: the brief's STRUCTURE (chain rows, action row, the
    // section and footer hairlines) aligns with the service ledger on the
    // content column, and only its PROSE is capped — headline and paragraphs
    // carry their own ch measures below. A wrapper cap here made the brief's
    // two hairlines stop 364px short of the "Sedan sist" rule directly above
    // them, which read as a broken edge rather than a narrower column.
    <div className="grid gap-5">
      {model.mode.kind === "building" ? <BriefIndexingPoll /> : null}

      {/* Only the machine stamp is a true eyebrow. The gap phrase is a
       * sentence ("sedan du var här i fredags"), so it runs sentence-case
       * beside it rather than joining the uppercase run. */}
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
          {model.dateline.stamp}
        </span>
        <span className="text-muted-foreground text-[12px]">{model.dateline.gap}</span>
      </p>

      {model.headline.length > 0 ? (
        <h3 className="font-heading text-foreground max-w-[42ch] text-[16px] leading-[1.4] font-bold tracking-[-0.01em] text-balance">
          <BriefSegments segments={model.headline} variant="headline" />
        </h3>
      ) : null}

      {model.paragraphs.length > 0 ? (
        <div className="text-fg-2 grid max-w-[62ch] gap-3.5 text-[14px] leading-[1.65]">
          {model.paragraphs.map((paragraph, i) => (
            <p key={i}>
              <BriefSegments segments={paragraph} />
            </p>
          ))}
        </div>
      ) : null}

      {model.actions.length > 0 ? <BriefActions actions={model.actions} /> : null}

      {model.section.kind === "chainIntro" || model.section.kind === "chainSteps" ? (
        <BriefChainSection section={model.section} />
      ) : model.section.kind === "ghostPreview" ? (
        <BriefGhostPreview />
      ) : model.section.kind === "questions" ? (
        <BriefQuestionList section={model.section} />
      ) : null}

      <BriefFooter footer={model.footer} />
    </div>
  );
}
