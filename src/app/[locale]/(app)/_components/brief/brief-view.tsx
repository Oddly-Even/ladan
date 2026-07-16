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
 * ledger — absent blocks collapse instead of reserving space.
 */
export function BriefView({ model }: { model: BriefModel }) {
  return (
    <div className="grid max-w-[720px] gap-5">
      {model.mode.kind === "building" ? <BriefIndexingPoll /> : null}

      <p className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
        {model.dateline}
      </p>

      <h3 className="font-heading text-foreground max-w-[36ch] text-[19px] leading-[1.35] font-bold tracking-[-0.015em] text-balance">
        <BriefSegments segments={model.headline} variant="headline" />
      </h3>

      <div className="text-fg-2 grid max-w-[62ch] gap-3.5 text-[14px] leading-[1.65]">
        {model.paragraphs.map((paragraph, i) => (
          <p key={i}>
            <BriefSegments segments={paragraph} />
          </p>
        ))}
      </div>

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
