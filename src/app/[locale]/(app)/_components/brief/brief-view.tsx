import type { BriefModel } from "@/lib/brief/types";
import { BriefSegments } from "./brief-segments";
import { BriefActions, type BriefAddSourceProps } from "./brief-actions";
import { BriefChainSection } from "./brief-chain-section";
import { BriefGhostPreview } from "./brief-ghost-preview";
import { BriefQuestionList } from "./brief-question-list";
import { BriefFooter } from "./brief-footer";
import { BriefIndexingPoll } from "./brief-indexing-poll";

/**
 * Morgonbriefen — the fixed anatomy, top to bottom: dateline → conclusion
 * headline → ≤2 paragraphs → ≤3 actions → phase section under a hairline →
 * quiet status footer. One centered ~660px column; on a normal day the page
 * doesn't scroll (the calm brief renders nothing it doesn't need — absent
 * blocks collapse instead of reserving space).
 */
export function BriefView({
  model,
  addSource,
}: {
  model: BriefModel;
  addSource: BriefAddSourceProps | null;
}) {
  return (
    <div className="mx-auto flex min-h-[calc(100dvh-11.5rem)] w-full max-w-[660px] flex-col gap-10 pt-[3vh]">
      {model.mode.kind === "building" ? <BriefIndexingPoll /> : null}

      <div className="grid gap-6">
        <p className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
          {model.dateline}
        </p>

        <h1 className="font-heading text-foreground max-w-[24ch] text-[27px] leading-[1.3] font-extrabold tracking-[-0.02em] text-balance">
          <BriefSegments segments={model.headline} variant="headline" />
        </h1>

        <div className="text-fg-2 grid max-w-[62ch] gap-4 text-[15px] leading-[1.7]">
          {model.paragraphs.map((paragraph, i) => (
            <p key={i}>
              <BriefSegments segments={paragraph} />
            </p>
          ))}
        </div>

        {model.actions.length > 0 ? (
          <BriefActions actions={model.actions} addSource={addSource} />
        ) : null}

        {model.section.kind === "chainIntro" || model.section.kind === "chainSteps" ? (
          <BriefChainSection section={model.section} />
        ) : model.section.kind === "ghostPreview" ? (
          <BriefGhostPreview />
        ) : model.section.kind === "questions" ? (
          <BriefQuestionList section={model.section} />
        ) : null}
      </div>

      <div className="mt-auto">
        <BriefFooter footer={model.footer} />
      </div>
    </div>
  );
}
