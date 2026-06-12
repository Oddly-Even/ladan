import { describe, expect, it } from "vitest";

import { buildAssistantSteeringPrompt } from "@/lib/mcp/steering-prompt";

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
