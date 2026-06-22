/**
 * The fixed curated-document template catalog. Incident report is the flagship
 * (the "document it for next time" case); the rest cover the common shapes of
 * staff-head knowledge that no website or dataset captures. Each is bilingual
 * (sv default, en) and authored in code like `src/lib/recipes/catalog.ts`.
 *
 * Section `required` flags drive the completeness check: a draft that leaves a
 * required section empty surfaces it in `missing[]` so the operator knows what
 * still needs gathering.
 */
import type { CuratedTemplate } from "./types";

export const CURATED_TEMPLATE_DEFAULTS: CuratedTemplate[] = [
  {
    id: "incident",
    type: "Incident",
    conceptIdPrefix: "incidents",
    title: { sv: "Incidentrapport", en: "Incident report" },
    description: {
      sv: "Dokumentera en händelse så att nästa person vet vad som hände och hur den löstes.",
      en: "Document an event so the next person knows what happened and how it was resolved.",
    },
    suggestedTags: ["incident"],
    sections: [
      {
        key: "summary",
        heading: { sv: "Sammanfattning", en: "Summary" },
        guidance: {
          sv: "Vad hände, i en eller två meningar.",
          en: "What happened, in one or two sentences.",
        },
        required: true,
      },
      {
        key: "timeline",
        heading: { sv: "Tidslinje", en: "Timeline" },
        guidance: {
          sv: "När upptäcktes det och vilka steg togs, i tidsordning.",
          en: "When it was detected and the steps taken, in order.",
        },
        required: false,
      },
      {
        key: "impact",
        heading: { sv: "Påverkan och berörda", en: "Impact and who was affected" },
        guidance: {
          sv: "Vilka tjänster, system eller personer påverkades och hur.",
          en: "Which services, systems or people were affected, and how.",
        },
        required: true,
      },
      {
        key: "root_cause",
        heading: { sv: "Grundorsak", en: "Root cause" },
        guidance: {
          sv: "Vad som låg bakom händelsen, så långt det är känt.",
          en: "What underlay the event, as far as it is known.",
        },
        required: true,
      },
      {
        key: "resolution",
        heading: { sv: "Åtgärd", en: "Resolution" },
        guidance: {
          sv: "Vad som gjordes för att lösa det.",
          en: "What was done to resolve it.",
        },
        required: true,
      },
      {
        key: "prevention",
        heading: { sv: "Uppföljning och förebyggande", en: "Follow-up and prevention" },
        guidance: {
          sv: "Vad som ska göras för att det inte ska hända igen.",
          en: "What should be done so it does not happen again.",
        },
        required: false,
      },
    ],
  },
  {
    id: "faq",
    type: "FAQ",
    conceptIdPrefix: "faq",
    title: { sv: "Vanlig fråga", en: "FAQ entry" },
    description: {
      sv: "En fråga och ett tydligt, källbart svar.",
      en: "A question and a clear, sourceable answer.",
    },
    suggestedTags: ["faq"],
    sections: [
      {
        key: "question",
        heading: { sv: "Fråga", en: "Question" },
        guidance: {
          sv: "Frågan så som någon faktiskt skulle ställa den.",
          en: "The question as someone would actually ask it.",
        },
        required: true,
      },
      {
        key: "answer",
        heading: { sv: "Svar", en: "Answer" },
        guidance: {
          sv: "Ett kort, korrekt svar.",
          en: "A short, correct answer.",
        },
        required: true,
      },
      {
        key: "details",
        heading: { sv: "Mer information", en: "More information" },
        guidance: {
          sv: "Undantag, gränsfall eller länkar till mer.",
          en: "Exceptions, edge cases or links to more.",
        },
        required: false,
      },
    ],
  },
  {
    id: "howto",
    type: "How-to",
    conceptIdPrefix: "how-to",
    title: { sv: "Guide", en: "How-to guide" },
    description: {
      sv: "Steg-för-steg för att utföra en uppgift.",
      en: "Step-by-step instructions to perform a task.",
    },
    suggestedTags: ["how-to"],
    sections: [
      {
        key: "goal",
        heading: { sv: "Mål", en: "Goal" },
        guidance: {
          sv: "Vad guiden hjälper till att uppnå.",
          en: "What this guide helps you achieve.",
        },
        required: true,
      },
      {
        key: "prerequisites",
        heading: { sv: "Förutsättningar", en: "Prerequisites" },
        guidance: {
          sv: "Vad som behövs innan man börjar (behörighet, verktyg).",
          en: "What you need before you start (access, tools).",
        },
        required: false,
      },
      {
        key: "steps",
        heading: { sv: "Steg", en: "Steps" },
        guidance: {
          sv: "De numrerade stegen, i ordning.",
          en: "The numbered steps, in order.",
        },
        required: true,
      },
      {
        key: "troubleshooting",
        heading: { sv: "Om något går fel", en: "Troubleshooting" },
        guidance: {
          sv: "Vanliga problem och hur man löser dem.",
          en: "Common problems and how to fix them.",
        },
        required: false,
      },
    ],
  },
  {
    id: "routine",
    type: "Routine",
    conceptIdPrefix: "routines",
    title: { sv: "Rutin", en: "Routine" },
    description: {
      sv: "Hur ett återkommande arbetssätt går till hos er.",
      en: "How a recurring way of working is done at your organization.",
    },
    suggestedTags: ["routine"],
    sections: [
      {
        key: "purpose",
        heading: { sv: "Syfte", en: "Purpose" },
        guidance: {
          sv: "Varför rutinen finns och när den gäller.",
          en: "Why the routine exists and when it applies.",
        },
        required: true,
      },
      {
        key: "responsible",
        heading: { sv: "Ansvar", en: "Responsibility" },
        guidance: {
          sv: "Vem som gör vad.",
          en: "Who does what.",
        },
        required: false,
      },
      {
        key: "procedure",
        heading: { sv: "Tillvägagångssätt", en: "Procedure" },
        guidance: {
          sv: "Stegen i rutinen.",
          en: "The steps of the routine.",
        },
        required: true,
      },
      {
        key: "exceptions",
        heading: { sv: "Undantag", en: "Exceptions" },
        guidance: {
          sv: "När man avviker och hur.",
          en: "When you deviate, and how.",
        },
        required: false,
      },
    ],
  },
  {
    id: "decision",
    type: "Decision",
    conceptIdPrefix: "decisions",
    title: { sv: "Beslut", en: "Decision record" },
    description: {
      sv: "Ett beslut, varför det togs och vad som övervägdes.",
      en: "A decision, why it was made and what was considered.",
    },
    suggestedTags: ["decision"],
    sections: [
      {
        key: "context",
        heading: { sv: "Bakgrund", en: "Context" },
        guidance: {
          sv: "Vilken fråga eller vilket problem beslutet svarar på.",
          en: "The question or problem the decision answers.",
        },
        required: true,
      },
      {
        key: "decision",
        heading: { sv: "Beslut", en: "Decision" },
        guidance: {
          sv: "Vad som beslutades.",
          en: "What was decided.",
        },
        required: true,
      },
      {
        key: "alternatives",
        heading: { sv: "Övervägda alternativ", en: "Alternatives considered" },
        guidance: {
          sv: "Vilka andra vägar som vägdes och varför de valdes bort.",
          en: "Other options weighed and why they were not chosen.",
        },
        required: false,
      },
      {
        key: "consequences",
        heading: { sv: "Konsekvenser", en: "Consequences" },
        guidance: {
          sv: "Vad beslutet innebär framåt.",
          en: "What the decision means going forward.",
        },
        required: false,
      },
    ],
  },
  {
    id: "note",
    type: "Note",
    conceptIdPrefix: "notes",
    title: { sv: "Anteckning", en: "Note" },
    description: {
      sv: "Fritt innehåll utan fast struktur.",
      en: "Free-form content with no fixed structure.",
    },
    suggestedTags: [],
    sections: [
      {
        key: "body",
        heading: { sv: "Innehåll", en: "Content" },
        guidance: {
          sv: "Skriv ditt innehåll här.",
          en: "Write your content here.",
        },
        required: true,
      },
    ],
  },
];
