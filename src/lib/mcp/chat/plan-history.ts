/**
 * Fold `data-plan` UI parts back into model-visible history. The AI SDK's
 * `convertToModelMessages` silently drops `data-*` parts, so without this the
 * model has zero trace on later turns that a planning pass ever ran — it
 * would deny plan mode exists and could not explain why calls were deferred
 * (the observed failure). The route runs this over the incoming UI messages
 * before converting them.
 */
import type { UIMessage } from "ai";
import type { PlanStep, PlanUIData } from "./plan-ui";

function stepPhrase(step: PlanStep): string {
  switch (step.state) {
    case "done":
      return `${step.tool} (ran, read-only)`;
    case "deferred":
      return `${step.tool} (deferred to act pass, not executed during planning)`;
    case "error":
      return `${step.tool} (failed during planning)`;
    case "running":
      return `${step.tool} (interrupted)`;
    default:
      // Tolerate states this build doesn't know (old or future histories).
      return `${step.tool} (${String(step.state)})`;
  }
}

function planPartText(data: PlanUIData): string {
  const lines = [
    "[Plan mode ran before this answer: a read-only planning pass researched the request.",
    "Mutating tools were stubbed during planning (deferred, not executed); they ran only in the act pass that followed.",
  ];
  if (data.status === "planning") {
    lines.push("The planning pass was interrupted before it finished.");
  }
  if (data.steps.length > 0) {
    lines.push(`Planning steps: ${data.steps.map(stepPhrase).join("; ")}.`);
  }
  const plan = data.plan.trim();
  if (plan) {
    lines.push(`Plan:\n${plan}`);
  }
  return `${lines.join("\n")}]`;
}

/**
 * Replace every assistant `data-plan` part with an equivalent `text` part, in
 * place in the parts order (the plan precedes the answer text, and the model
 * should see it that way). Messages without plan parts pass through unchanged.
 */
export function foldPlanParts(messages: UIMessage[]): UIMessage[] {
  return messages.map((message) => {
    if (message.role !== "assistant") return message;
    if (!message.parts.some((p) => p.type === "data-plan")) return message;
    return {
      ...message,
      parts: message.parts.map((part) =>
        part.type === "data-plan"
          ? { type: "text" as const, text: planPartText((part as { data: PlanUIData }).data) }
          : part,
      ),
    };
  });
}
