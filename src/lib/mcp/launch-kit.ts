/**
 * Per-grant **launch kit** — the human-facing adoption artifacts an operator
 * sends out when an assistant goes live: an intranet/email one-pager and a
 * short announcement banner, generated from the grant's actual reachable
 * knowledge spaces (audience descriptions + example questions + stats, the
 * same records `describe_scope` serves the LLM).
 *
 * Adoption is mostly communication: end users never see Ladan, so the only
 * way they learn what their assistant knows is someone telling them. This
 * generates that telling from the live scope instead of leaving the operator
 * to hand-write it.
 *
 * The text is END-USER-FACING, so it is generated in the org's language
 * (`resolveOrgContext`, the `openwebui/defaults.ts` convention) — NOT through
 * the next-intl operator catalogs. It must stay vendor-neutral: never name a
 * host platform. Deliberately no generated-at dates — a pasted one-pager
 * shouldn't rot on the intranet.
 */
import type { OrgLanguage } from "@/lib/openwebui/defaults";
import type { KnowledgeSpaceRecord } from "@/lib/mcp/tools/describe-scope";

export type LaunchKitSpace = Pick<
  KnowledgeSpaceRecord,
  "name" | "description" | "example_questions" | "document_count"
>;

export type LaunchKit = {
  /** Markdown one-pager for the intranet / launch email. */
  onePager: string;
  /** One-line announcement (Markdown) for a chat-platform banner. */
  bannerText: string;
};

export type BuildLaunchKitInput = {
  spaces: LaunchKitSpace[];
  organizationName: string;
  language: OrgLanguage;
};

const MAX_NAMED_SPACES = 3;
const MAX_QUESTIONS = 6;

export function buildLaunchKit(input: BuildLaunchKitInput): LaunchKit {
  const { spaces, language } = input;
  const org = input.organizationName.trim();
  const sv = language === "sv";

  const topics = listNames(
    spaces.map((s) => s.name),
    sv,
  );
  const questions = roundRobinQuestions(spaces, MAX_QUESTIONS);

  const bannerText = sv
    ? `🔎 ${org ? `${org}s assistent` : "Assistenten"} kan nu svara på frågor om ${topics} — fråga med egna ord och få svar med källor.`
    : `🔎 ${org ? `${org}'s assistant` : "The assistant"} can now answer questions about ${topics} — ask in your own words and get cited answers.`;

  const lines: string[] = [];
  if (sv) {
    lines.push(`# Din assistent kan nu svara på frågor om ${topics}`);
    lines.push("");
    lines.push(
      `${org ? `Assistenten är kopplad till ${org}s kunskapsbas` : "Assistenten är kopplad till organisationens kunskapsbas"} och svarar utifrån verifierade källor — varje svar visar varifrån uppgiften kommer.`,
    );
    lines.push("");
    lines.push("## Det här kan den hjälpa dig med");
    for (const space of spaces) lines.push(`- **${space.name}** — ${spaceBlurb(space, "sv")}`);
    if (questions.length > 0) {
      lines.push("");
      lines.push("## Prova att fråga");
      for (const q of questions) lines.push(`- ”${q}”`);
    }
    lines.push("");
    lines.push(
      "Fråga med egna ord — assistenten letar upp svaret åt dig. Hittar den inget i källorna säger den det, i stället för att gissa. Innehållet hålls uppdaterat automatiskt.",
    );
  } else {
    lines.push(`# Your assistant can now answer questions about ${topics}`);
    lines.push("");
    lines.push(
      `${org ? `The assistant is connected to ${org}'s knowledge base` : "The assistant is connected to the organization's knowledge base"} and answers from verified sources — every answer shows where the information comes from.`,
    );
    lines.push("");
    lines.push("## What it can help you with");
    for (const space of spaces) lines.push(`- **${space.name}** — ${spaceBlurb(space, "en")}`);
    if (questions.length > 0) {
      lines.push("");
      lines.push("## Try asking");
      for (const q of questions) lines.push(`- “${q}”`);
    }
    lines.push("");
    lines.push(
      "Ask in your own words — the assistant looks the answer up for you. If the sources don't cover it, it says so instead of guessing. The content is kept up to date automatically.",
    );
  }

  return { onePager: lines.join("\n"), bannerText };
}

/** "A, B och C" / "A, B, and C", capped with "med mera" / "and more". */
function listNames(names: string[], sv: boolean): string {
  const named = names.slice(0, MAX_NAMED_SPACES);
  const overflow = names.length > MAX_NAMED_SPACES;
  if (named.length === 0)
    return sv ? "organisationens kunskapsbas" : "the organization's knowledge base";
  if (named.length === 1)
    return overflow ? (sv ? `${named[0]} med mera` : `${named[0]} and more`) : named[0]!;
  const head = named.slice(0, -1).join(", ");
  const last = named[named.length - 1]!;
  const joined = sv ? `${head} och ${last}` : `${head} and ${last}`;
  return overflow ? (sv ? `${joined} med mera` : `${joined}, and more`) : joined;
}

/** The operator-authored description, falling back to a derived stats line. */
function spaceBlurb(space: LaunchKitSpace, lang: OrgLanguage): string {
  const description = space.description?.trim();
  if (description) return description;
  return lang === "sv"
    ? `${space.document_count} dokument att söka i.`
    : `${space.document_count} searchable documents.`;
}

/** Up to `max` questions, round-robin so every space gets represented. */
function roundRobinQuestions(spaces: LaunchKitSpace[], max: number): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < max; i++) {
    let any = false;
    for (const space of spaces) {
      const q = space.example_questions[i];
      if (!q) continue;
      any = true;
      out.push(q);
      if (out.length >= max) break;
    }
    if (!any) break;
  }
  return out;
}
