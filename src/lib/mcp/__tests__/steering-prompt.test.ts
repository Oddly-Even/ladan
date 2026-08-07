import { describe, expect, it } from "vitest";

import {
  buildAssistantSteeringPrompt,
  LADAN_PROMPT_BEGIN,
  LADAN_PROMPT_END,
  removeLadanSection,
  upsertLadanSection,
} from "@/lib/mcp/steering-prompt";

describe("buildAssistantSteeringPrompt", () => {
  it("always emits the base 'use the tools' block", () => {
    const out = buildAssistantSteeringPrompt({ toolKinds: ["search_knowledge"] });
    expect(out).toContain("USING THE AVAILABLE TOOLS");
    expect(out).toContain("answer in the user's language");
  });

  it("uses the org name when provided, omits the clause otherwise", () => {
    expect(buildAssistantSteeringPrompt({ toolKinds: [], orgName: "Kommun X" })).toContain(
      "You are an assistant for Kommun X.",
    );
    expect(buildAssistantSteeringPrompt({ toolKinds: [] })).toContain(
      "You are a grounded assistant.",
    );
  });

  it("adds the files + resource_link add-ons when a file-workbench kind is present", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["ingest_url", "file_workbench_qa"],
    });
    expect(out).toContain("The user may attach files.");
    expect(out).toContain("linked resource (a reusable URI)");
  });

  it("adds the audio add-on only when transcribe is present", () => {
    const withAudio = buildAssistantSteeringPrompt({ toolKinds: ["audio_transcribe"] });
    expect(withAudio).toContain('call "ingest_audiofiles"');
    // start → fetch split + the no-false-promises rule.
    expect(withAudio).toContain('"get_transcript" for the transcript');
    expect(withAudio).toContain("Never promise to deliver the transcript later");
    const withoutAudio = buildAssistantSteeringPrompt({ toolKinds: ["file_workbench_qa"] });
    expect(withoutAudio).not.toContain('call "ingest_audiofiles"');
  });

  it("audio-only kinds (no file_workbench_* kind) still get the files + resource_link add-ons", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["ingest_url", "audio_transcribe", "audio_transcription_status"],
    });
    expect(out).toContain("The user may attach files.");
    expect(out).toContain("linked resource (a reusable URI)");
  });

  it("adds the ask_user add-on when ask_user is present", () => {
    const out = buildAssistantSteeringPrompt({ toolKinds: ["search_knowledge", "ask_user"] });
    expect(out).toContain('If an "ask_user" tool is available');
    // Grounds the options against real data so it never offers entities (e.g. a
    // municipality) absent from the scoped datasets.
    expect(out).toContain("Only offer options you can act on");
    expect(out).toContain("If only one value is possible, use it directly without asking.");
    // No escape hatch when the options already are the complete set.
    expect(out).toContain("set allowOther to false");
  });

  it("adds the grounding add-on when grounding is present", () => {
    const out = buildAssistantSteeringPrompt({ toolKinds: ["grounding"] });
    expect(out).toContain('"get_chat_grounding"');
  });

  it("adds the describe_scope add-on when describe_scope is present", () => {
    const out = buildAssistantSteeringPrompt({ toolKinds: ["search_knowledge", "describe_scope"] });
    expect(out).toContain('"what_i_can_help_with"');
    const without = buildAssistantSteeringPrompt({ toolKinds: ["search_knowledge"] });
    expect(without).not.toContain('"what_i_can_help_with"');
  });

  it("adds the datasets add-on when list_datasets is present, not otherwise", () => {
    const withDatasets = buildAssistantSteeringPrompt({
      toolKinds: ["list_datasets", "query_dataset"],
    });
    expect(withDatasets).toContain('"query_dataset"');
    expect(withDatasets).toContain("Do NOT say you lack access to a dataset");
    // Leads with the dataset's real scope and never asks an open dimension question.
    expect(withDatasets).toContain("state what the dataset actually covers");
    expect(withDatasets).toContain("Never ask an open-ended question about a dimension");
    const without = buildAssistantSteeringPrompt({ toolKinds: ["search_knowledge"] });
    expect(without).not.toContain('"query_dataset"');
  });

  it("adds the discovery add-on only in discovery exposure mode", () => {
    const discovery = buildAssistantSteeringPrompt({
      toolKinds: ["search_knowledge"],
      exposureMode: "discovery",
    });
    expect(discovery).toContain('"search_tools"');
    expect(discovery).toContain("activated automatically");
    const flat = buildAssistantSteeringPrompt({
      toolKinds: ["search_knowledge"],
      exposureMode: "flat",
    });
    expect(flat).not.toContain('"search_tools"');
  });

  it("near-miss: a knowledge-only grant pulls in no file/audio/ask/discovery add-ons", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["search_knowledge", "browse_documents", "get_document"],
    });
    expect(out).not.toContain("The user may attach files.");
    expect(out).not.toContain('call "ingest_audiofiles"');
    expect(out).not.toContain('If an "ask_user" tool is available');
    expect(out).not.toContain('"search_tools"');
    // Just the base block, no blank-line-joined add-ons.
    expect(out.split("\n\n")).toHaveLength(1);
  });
});

describe("buildAssistantSteeringPrompt — host-aware output", () => {
  const HOST_KINDS = ["search_knowledge", "describe_scope", "ingest_url", "file_workbench_qa"];

  it("without a host, the prompt is unchanged — the copy-paste and MCP instructions surfaces", () => {
    // Regression pin: `host` is the only thing that may shift these outputs, so a
    // host-less build must keep the exact wording those two surfaces ship today.
    const out = buildAssistantSteeringPrompt({ toolKinds: HOST_KINDS, orgName: "Kommun X" });
    expect(out).toContain("You are an assistant for Kommun X.");
    expect(out).toContain("If the tools return nothing useful, say so plainly");
    expect(out).toContain('call the "what_i_can_help_with" tool and present the knowledge spaces');
    expect(out).toContain("ingest each file's URL with the server's ingest tool");
    expect(out).not.toContain("Tool precedence:");
    expect(out).not.toContain("Tool names below are written unprefixed.");
  });

  it("with a host, drops the identity sentence and never carries the org name", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["search_knowledge"],
      orgName: "Kommun X",
      host: { serverLabel: "Ladan · Bygglov" },
    });
    expect(out).not.toContain("You are an assistant for");
    expect(out).not.toContain("You are a grounded assistant.");
    expect(out).not.toContain("Kommun X");
    expect(out).toContain('These instructions cover the knowledge tools from "Ladan · Bygglov".');
    expect(out).toContain("they do not describe what the assistant is");
    // The grounding body itself survives — that is the point of the block.
    expect(out).toContain("USING THE AVAILABLE TOOLS");
  });

  it("emits the precedence rule for every host, even one holding no knowledge", () => {
    // Unconditional on purpose: the operator can attach knowledge after we
    // provisioned, and this pushed text does not refresh itself.
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["search_knowledge"],
      host: { ownKnowledge: "none" },
    });
    expect(out).toContain("Tool precedence:");
    expect(out).toContain("ADDITIONAL source, not a replacement");
    expect(out).toContain("Similar names do not make two tools the same tool");
    expect(out).not.toContain("This assistant already has its own knowledge attached");
    expect(out).not.toContain("may already have passages from its own knowledge sources");
  });

  it("names the host's own knowledge tools and sources in tool mode", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["search_knowledge"],
      host: {
        ownKnowledge: "tools",
        ownKnowledgeToolNames: ["knowledge__search_knowledge", "knowledge__describe_source"],
        ownKnowledgeLabels: ["Collection 'HR'", "Website 'intranet'"],
      },
    });
    expect(out).toContain("This assistant already has its own knowledge attached");
    expect(out).toContain("knowledge__search_knowledge, knowledge__describe_source");
    expect(out).toContain("Collection 'HR'; Website 'intranet'");
    expect(out).toContain("Search those first");
  });

  it("notes pre-injected passages in inject mode", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["search_knowledge"],
      host: { ownKnowledge: "injected", ownKnowledgeLabels: ["Collection 'HR'"] },
    });
    expect(out).toContain("may already have passages from its own knowledge sources");
    expect(out).not.toContain("This assistant already has its own knowledge attached");
  });

  it("states the tool-name prefix once when the host renames our tools", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["search_knowledge"],
      host: { toolNamePrefix: "ladan___bygglov" },
    });
    expect(out).toContain("`ladan___bygglov__<name>`");
    expect(out).toContain("match on the suffix");
  });

  it("stops the dead-end when the host has other tools that could cover the question", () => {
    const out = buildAssistantSteeringPrompt({ toolKinds: ["search_knowledge"], host: {} });
    expect(out).toContain(
      "after you have also tried the other tools that could legitimately cover",
    );
  });

  it("scopes the describe_scope add-on to this server under a host", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["search_knowledge", "describe_scope"],
      host: { ownKnowledge: "tools" },
    });
    expect(out).toContain('"what_i_can_help_with" describes only what THIS server reaches');
    expect(out).toContain("never present this server's answer as the assistant's whole scope");
    expect(out).not.toContain("If the user asks what you can help with, what you know about, or");
  });

  it("routes only the files the host cannot handle itself, via its download URL", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["ingest_url", "file_workbench_qa"],
      host: { fileReferenceUrls: true },
    });
    expect(out).toContain("An attachment may come with a download URL");
    expect(out).toContain("prefer the assistant's own file-reading tool when it has one");
    expect(out).toContain("when the file is tabular, is audio, was too large to be inlined");
    // The blanket "ingest every attachment" instruction is gone.
    expect(out).not.toContain("ingest each file's URL with the server's ingest tool");
  });

  it("omits the download-URL sentence for a host that cannot hand out file URLs", () => {
    const out = buildAssistantSteeringPrompt({
      toolKinds: ["ingest_url", "file_workbench_qa"],
      host: { fileReferenceUrls: false },
    });
    expect(out).not.toContain("An attachment may come with a download URL");
    expect(out).toContain("The user may attach files.");
  });
});

describe("Ladan prompt section markers", () => {
  it("upsert appends a marked section to an empty or operator prompt", () => {
    expect(upsertLadanSection("", "GEN")).toBe(`${LADAN_PROMPT_BEGIN}\nGEN\n${LADAN_PROMPT_END}`);
    const withOperator = upsertLadanSection("My persona.", "GEN");
    expect(withOperator).toBe(`My persona.\n\n${LADAN_PROMPT_BEGIN}\nGEN\n${LADAN_PROMPT_END}`);
  });

  it("upsert replaces ONLY the fenced section, preserving operator text around it", () => {
    const existing = `Above text.\n\n${LADAN_PROMPT_BEGIN}\nOLD\n${LADAN_PROMPT_END}\n\nBelow text.`;
    const out = upsertLadanSection(existing, "NEW");
    expect(out).toContain("Above text.");
    expect(out).toContain("Below text.");
    expect(out).toContain("NEW");
    expect(out).not.toContain("OLD");
  });

  it("remove strips the section and its markers, leaving the rest", () => {
    const existing = `Keep me.\n\n${LADAN_PROMPT_BEGIN}\nGEN\n${LADAN_PROMPT_END}`;
    const out = removeLadanSection(existing);
    expect(out).toBe("Keep me.");
    expect(out).not.toContain(LADAN_PROMPT_BEGIN);
  });
});
