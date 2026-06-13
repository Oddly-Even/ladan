/**
 * `/api/mcp-playground/chat` — operator-only streaming chat that wires a
 * picked completion model to an MCP server's tools, so operators can see how
 * a real LLM host drives the server (tool selection + answer synthesis), not
 * just hand-fill one tool at a time. Complements the per-tool Test dialog.
 *
 * Not localized (machine route, no `[locale]` prefix). Auth is the operator
 * session via `requireCanApi` — same gate as the playground server actions.
 * The MCP tools run through the shared in-memory transport (`caller: null`),
 * identical to the per-tool playground, so behaviour matches the wire incl.
 * server-side tool discovery.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  generateObject,
  stepCountIs,
  streamText,
  type ModelMessage,
  type UIMessage,
  type UIMessageStreamWriter,
} from "ai";
import type { ElicitRequest } from "@modelcontextprotocol/sdk/types.js";
import { requireCanApi } from "@/lib/auth/authz";
import { loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";
import { routing } from "@/i18n/routing";
import { resolveCompletionModel, chatModelForCredential } from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";
import {
  connectPlaygroundMcpClient,
  type ElicitationHandler,
} from "@/lib/mcp/tools/playground-mcp-client";
import { createPendingElicitation } from "@/lib/mcp/chat/elicitation-registry";
import type { ElicitationUIData, ElicitOption } from "@/lib/mcp/chat/elicitation-ui";
import {
  buildAiSdkToolsFromDefs,
  listToolsSafe,
  type AdapterToolOutput,
  type McpToolDef,
} from "@/lib/mcp/chat/mcp-tools-adapter";
import { foldPlanParts } from "@/lib/mcp/chat/plan-history";
import { EXPOSURE_MODES, META_TOOL_NAMES, resolveExposureSettings } from "@/lib/mcp/exposure";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { isFeatureEnabled } from "@/lib/usage/feature-settings";
import type { CallPhase } from "@/lib/usage/types";
import type { PlanStep, PlanUIData } from "@/lib/mcp/chat/plan-ui";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const log = logger.child({ component: "mcp-playground-chat" });

const BodySchema = z.object({
  serverSlug: z.string().min(1),
  /**
   * When set, the chat runs under this Access grant's effective scope — the
   * grant's collection + capability ceiling is applied to the tool surface, so
   * the operator sees exactly what that integration's bearer would drive. The
   * gate then becomes `manage ApiKey`. Omit it for the plain endpoint playground.
   */
  apiKeyId: z.string().uuid().optional(),
  completionModelId: z.string().uuid(),
  /** Shared playground session id, so files ingested in the session are visible. */
  sessionId: z.string().min(1),
  /** UI messages from `useChat`; validated structurally by `convertToModelMessages`. */
  messages: z.array(z.unknown()),
  /**
   * Files the operator attached in the composer, already staged via
   * `/api/uploads`. Handed to the model as URLs so IT ingests them with the
   * server's own tool — we never ingest server-side (mirrors the wire flow).
   */
  attachments: z.array(z.object({ name: z.string(), url: z.string().url() })).optional(),
  /** Operator's active UI locale, so localized tool titles match the page chrome. */
  locale: z.enum(routing.locales).optional(),
  /**
   * Exposure picked in the chat panel (mirrors the wire's `?tools=`). Omitted →
   * the server default (discovery templates keep their handshake, others flat).
   */
  exposure: z
    .array(z.enum(EXPOSURE_MODES))
    .min(1)
    .optional()
    .refine((m) => !m || !(m.includes("flat") && m.includes("discovery")), {
      message: "flat and discovery are mutually exclusive",
    }),
});

/** Cap the agentic loop so a misbehaving model can't run tools indefinitely.
 * Higher than a one-shot call: a server with discovery needs search_tools +
 * load_tools steps before it even reaches the real tools. */
const MAX_STEPS = 12;

/**
 * Default host system prompt. A real grounded chat host instructs the model to
 * answer from the server's tools rather than its own knowledge — without this,
 * a capable model just answers from memory and never calls a tool, which makes
 * the preview useless for validating the tools. English (machine instruction,
 * out of i18n scope, like tool descriptions); the model still replies in the
 * user's language.
 */
const SYSTEM_PROMPT =
  "You are a test client for an MCP server whose tools retrieve a specific organization's own " +
  "knowledge and services. Answer the user by USING THE AVAILABLE TOOLS to look things up — do " +
  "not rely on your own prior knowledge for questions about specific topics, places, people, " +
  "documents, or services. Call the most relevant tool before answering and base your answer on " +
  "what it returns; if the tools return nothing useful, say so plainly instead of inventing facts. " +
  "Only skip tools for pure chit-chat (greetings, thanks). " +
  "If an `ask_user` tool is available for asking the user a multiple-choice question and the " +
  "request is ambiguous, make ONE call to that tool (supplying 2–8 options) instead of asking " +
  "the question in plain prose — ask a single question, do not repeat the call, and " +
  "wait for the user's pick before continuing. " +
  "If the only tools available are `search_tools` and `load_tools`, the real tools are hidden " +
  "behind discovery: call `search_tools` with keywords to find relevant tools, then `load_tools` " +
  "with their exact names to enable them, and only then call them. " +
  "When a tool returns a linked resource (a reusable URI), you may pass that same URI to other " +
  "tools that accept URLs — e.g. to make an already-uploaded file available to a different tool — " +
  "instead of asking the user to upload it again.";

/** Steps for the (cheaper) planning pass — enough to research, not to execute. */
const PLAN_MAX_STEPS = 8;

/**
 * Per-turn router: decides whether THIS request intends a state change (so the
 * plan pass is worth running) vs a read-only question. A cheap, tool-free
 * structured call — replaces the old static "server can mutate ⇒ always plan".
 */
const NEEDS_CHANGE_SCHEMA = z.object({ needsChange: z.boolean() });
const PLAN_ROUTER_SYSTEM =
  "You are a router for an MCP operator chat. Decide whether fulfilling the user's latest message " +
  "will require CHANGING server or deployment state — creating, updating, deleting, applying, " +
  "configuring, linking, or triggering something — as opposed to a read-only question, lookup, or " +
  "chit-chat. Set needsChange=true only when a state change is clearly intended. Meta-questions " +
  "about this chat itself, the assistant, plan mode, or why a previous call failed or was " +
  "deferred are NOT state changes — set needsChange=false for those.";

/**
 * Prepended to the system prompt for the planning pass. The pass runs against a
 * plan-mode connection (`planMode` — mutating tools defer instead of executing,
 * so the model genuinely can't mutate), and this names the mechanism and asks
 * the model to research live state, confirm tool names + argument shapes, and
 * emit a plan — instead of guessing, failing, and retrying. The act pass then
 * carries the plan out.
 */
const PLAN_INSTRUCTION =
  "PLAN MODE — this turn runs in two passes: this read-only planning pass first, then an act pass " +
  "that executes changes. You are in the planning pass now. Tools that change state are visible " +
  "but STUBBED: calling one validates your arguments and records the step but executes nothing — " +
  "it returns a deferral note and will only really run in the act pass. Never claim a change has " +
  "been made here, and never retry a deferred call. Inspect current state with the read-only tools " +
  "and confirm the exact tool names and argument shapes you need, then output a short numbered " +
  "plan: for each step, the tool you'll call and the exact argument object. On a code-mode server, " +
  "calling a mutating codemode.* member inside run_code throws a 'Plan mode' error — read state " +
  "freely, but put mutating calls in the written plan instead of executing them. If the request " +
  "turns out to need no changes, reply with one line saying no plan is needed.";

const ACT_PROMPT =
  "Now carry out the plan — this is the act pass, where tools execute for real (including the " +
  "ones that were stubbed during planning). Call each tool with the argument shapes you " +
  "confirmed. Skip any step already done, and adjust if the live state differs from the plan. " +
  "Respond in the same language the user writes in.";

/**
 * Gate between the two passes: the planning pass sometimes ends with a
 * question for the user (ambiguity — the strict admin prompt demands exactly
 * that) instead of a plan. Running the act pass on a question produces the
 * observed failure ("I cannot carry out a plan…", in the wrong language), so a
 * cheap tool-free classifier decides whether the plan output is executable.
 */
const PLAN_GATE_SCHEMA = z.object({ readyToAct: z.boolean() });
const PLAN_GATE_SYSTEM =
  "You classify the output of a read-only planning pass in an operator chat. Set readyToAct=true " +
  "ONLY when the text is a concrete plan of tool steps that can be executed right now without " +
  "further user input. Set readyToAct=false when the text asks the user anything, requests a " +
  "choice or confirmation, says no plan/changes are needed, or otherwise must wait for the user.";

/**
 * Appended to the act/main system prompt whenever the server can change state,
 * so the model can explain the plan-then-act mechanism (including on turns the
 * router didn't plan) instead of denying it exists — the observed failure.
 */
/**
 * Appended for management-template servers (the admin chat). The hard backstop
 * is server-side — strict connections elicit an operator confirmation on every
 * mutating op and ignore a model-supplied `confirm` — but the prompt makes the
 * model behave well around it: clarify ambiguity instead of guessing, resolve
 * names to ids first, one change at a time, never fight the confirmation flow.
 */
const STRICT_ADMIN_PROMPT =
  "STRICT ADMIN MODE — this chat changes real platform configuration. Rules, in priority order: " +
  "(1) NEVER act on an ambiguous or underspecified instruction. If the target, scope, or intent " +
  "is not unambiguous, ask ONE clarifying question (via the ask_user tool when available, " +
  "otherwise in plain text) and STOP — do not guess. " +
  "(2) Resolve names to exact ids/slugs by reading current state with the read-only tools BEFORE " +
  "any change; if a name matches zero or several objects, ask instead of picking one. " +
  "(3) Make ONE change at a time and report its result before starting the next. " +
  "(4) Every state-changing tool call shows the operator a confirmation dialog they must approve — " +
  "tell the user to expect it and never try to suppress or work around it; there is no `confirm` " +
  "argument, never invent one. " +
  "(5) Never claim a change happened unless the tool result confirms it. A 'Cancelled' result " +
  "means the operator declined — accept that and ask what to do instead; do not retry the call.";

const PLAN_MECHANISM_NOTE =
  "This operator chat uses a plan-then-act flow: when a request intends a state change, a " +
  "read-only planning pass (shown to the user as a 'Plan' block) first researches the live state " +
  "and writes a plan — mutating tools are stubbed there (recorded as deferred, not executed) — " +
  "and an act pass then executes the plan with full tools. Mention this only if the user asks how " +
  "planning works or why a tool call was deferred or failed during planning.";

/**
 * Fold attached staging URLs into the latest user turn as an instruction to
 * ingest them with the server's own tool. Appended to the existing user message
 * (not a new turn) so providers that require alternating roles stay happy.
 */
function appendAttachmentNote(
  modelMessages: ModelMessage[],
  attachments: Array<{ name: string; url: string }> | undefined,
): void {
  if (!attachments || attachments.length === 0) return;
  const note =
    `The user attached ${attachments.length} file(s). Ingest them with the appropriate tool ` +
    `before answering, using these URLs:\n` +
    attachments.map((a) => `- ${a.name}: ${a.url}`).join("\n");

  const last = modelMessages[modelMessages.length - 1];
  if (last && last.role === "user") {
    if (typeof last.content === "string") {
      last.content = `${last.content}\n\n${note}`;
    } else {
      last.content.push({ type: "text", text: `\n\n${note}` });
    }
  } else {
    modelMessages.push({ role: "user", content: note });
  }
}

/** UI messages for this route carry the custom `data-elicitation` + `data-plan` parts. */
type PlaygroundUIMessage = UIMessage<unknown, { elicitation: ElicitationUIData; plan: PlanUIData }>;

/**
 * Reconstruct a renderable form from an elicitation request's `requestedSchema`.
 * Tuned for `ask_user` (a titled single-select `oneOf` + an optional free-text
 * field) but tolerant of the legacy `enum`/`enumNames` shape and of any other
 * simple form: the first enum-like property becomes the options, and any plain
 * string property flips `allowOther`.
 */
function reconstructForm(params: ElicitRequest["params"]): {
  message: string;
  options: ElicitOption[];
  allowOther: boolean;
} {
  const message = typeof params.message === "string" ? params.message : "";
  const schema = (params as { requestedSchema?: { properties?: Record<string, unknown> } })
    .requestedSchema;
  const props = schema?.properties ?? {};
  let options: ElicitOption[] = [];
  let allowOther = false;
  for (const def of Object.values(props)) {
    const d = def as {
      oneOf?: Array<{ const?: unknown; title?: unknown }>;
      enum?: unknown[];
      enumNames?: unknown[];
    };
    if (options.length === 0 && Array.isArray(d.oneOf) && d.oneOf.length > 0) {
      options = d.oneOf.map((o) => ({ value: String(o.const), label: String(o.title ?? o.const) }));
    } else if (options.length === 0 && Array.isArray(d.enum) && d.enum.length > 0) {
      const names = Array.isArray(d.enumNames) ? d.enumNames : [];
      options = d.enum.map((v, i) => ({ value: String(v), label: String(names[i] ?? v) }));
    } else {
      allowOther = true;
    }
  }
  return { message, options, allowOther };
}

export async function POST(request: Request) {
  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid request body" }, { status: 400 });
  }
  const { serverSlug, apiKeyId, completionModelId, sessionId, messages, attachments, locale } =
    parsed.data;
  // Null = server default, mirroring the wire's "no ?tools= param".
  const requestedExposure = parsed.data.exposure ?? null;

  // Grant-scoped runs are gated on `manage ApiKey` (the resource being tested is
  // the grant); the plain endpoint playground stays `manage McpServer`.
  const { user, denied } = await requireCanApi("manage", apiKeyId ? "ApiKey" : "McpServer");
  if (denied) return denied;
  // Thread the authenticated operator so privileged tools (the management
  // server) authorize against the real session + RBAC role over the in-memory
  // transport. The route is already admin-gated above.
  const operator = user ? { userId: user.id, role: user.role } : undefined;

  // Management chats run strict: every mutating op elicits an operator
  // confirmation (model-supplied `confirm` ignored) and the system prompt
  // demands clarify-then-stop on ambiguity. Detected by template, so the
  // global admin chat and the management server's own playground both qualify.
  const serverRow = await loadMcpServerBySlug(serverSlug);
  if (!serverRow) {
    return NextResponse.json({ error: "server not found" }, { status: 404 });
  }
  const strictAdmin = serverRow.templateId === "management";

  // The playground feature toggle gates the operator MCP-testing sandbox. The
  // management admin assistant (strict) shares this route but is operator
  // tooling, not a sandbox, so it stays available regardless.
  if (!strictAdmin && !(await isFeatureEnabled("playground"))) {
    return NextResponse.json({ error: "playground is disabled" }, { status: 403 });
  }

  const resolved = await resolveCompletionModel(completionModelId);
  const cred = await loadProviderCredential(resolved.providerCredentialId);
  if (!cred) {
    return NextResponse.json({ error: "provider credential not found" }, { status: 404 });
  }
  const model = chatModelForCredential(cred, resolved.modelName);

  // The stream writer is captured once `createUIMessageStream` runs `execute`;
  // the elicitation handler (invoked later, mid-tool-call) uses it to surface a
  // `data-elicitation` part to the browser and parks on the answer. Mirrors a
  // real elicitation-capable client: the in-memory roundtrip is real, the human
  // is just on the far side of the UI stream.
  let streamWriter: UIMessageStreamWriter<PlaygroundUIMessage> | undefined;
  const onElicit: ElicitationHandler = async (params) => {
    if (!streamWriter) return { action: "cancel" };
    const { elicitationId, promise } = createPendingElicitation(sessionId);
    streamWriter.write({
      type: "data-elicitation",
      id: elicitationId,
      data: { elicitationId, ...reconstructForm(params) },
    });
    return promise;
  };

  // Connect at the requested exposure (panel selector; null = server default)
  // so the chat exercises the same surface a wire client at that `?tools=`
  // would see — incl. the real search_tools / load_tools flow on a discovery
  // surface, where the live tool list starts as just the meta-tools (+ pinned)
  // and grows as the model loads.
  const connection = await connectPlaygroundMcpClient({
    serverSlug,
    apiKeyId,
    sessionId,
    exposure: requestedExposure,
    onElicit,
    operator,
    locale,
    confirmMutations: strictAdmin,
  });
  const liveDefs = await listToolsSafe(connection.client);
  const settings = await resolveExposureSettings(connection.mcpServerId, requestedExposure);
  const discovery = settings.modes.includes("discovery");

  // With discovery on, the hidden tools aren't in the live list yet, but the AI
  // SDK needs every tool defined up front (`activeTools` can only *narrow* the
  // set). Enumerate the full catalog via a throwaway flattened connection, union
  // it with the live meta-tools, and gate visibility per step with `activeTools`.
  let toolDefs: McpToolDef[] = liveDefs;
  let activeTools: string[] | undefined;
  if (discovery) {
    // confirmMutations must match the live connection — strict mode drops the
    // `confirm` field from input schemas, and this catalog defines the AI-SDK
    // tool shapes the model sees.
    const flat = await connectPlaygroundMcpClient({
      serverSlug,
      apiKeyId,
      sessionId,
      exposure: ["flat"],
      operator,
      locale,
      confirmMutations: strictAdmin,
    });
    const catalog = await listToolsSafe(flat.client);
    await flat.close();
    const byName = new Map<string, McpToolDef>();
    for (const def of [...liveDefs, ...catalog])
      if (!byName.has(def.name)) byName.set(def.name, def);
    toolDefs = [...byName.values()];
    activeTools = liveDefs.map((d) => d.name);
  }
  const tools = buildAiSdkToolsFromDefs(connection.client, toolDefs);

  // Fold the server's MCP `instructions` (returned at `initialize`) into the
  // system prompt, the same way a real MCP host would. Code-mode servers ship a
  // names-only index of the whole `codemode.*` surface here, so the model sees
  // every available tool up front instead of guessing from BM25 search_docs
  // hits. Discovery/flat servers set no instructions → prompt is unchanged.
  const serverInstructions = connection.client.getInstructions();

  // Prior turns' plan activity lives in `data-plan` parts, which
  // `convertToModelMessages` drops — fold them into text first so the model
  // remembers a planning pass ran (and can explain deferred calls).
  const modelMessages = await convertToModelMessages(foldPlanParts(messages as UIMessage[]));
  appendAttachmentNote(modelMessages, attachments);

  // Best-effort plan-then-act. Two gates: (1) can this server change state at all
  // (code-mode servers — run_code can do anything — or any server with a writable
  // member tool); only then is it worth (2) routing the specific turn with a
  // cheap classifier to see whether THIS request intends a change. Pure read-only
  // servers skip both and stay single-pass. The writable check excludes the
  // un-annotated meta-tools — they're surface plumbing, not member tools.
  const isCodeMode = toolDefs.some((d) => d.name === "run_code");
  const hasWritableTool = toolDefs.some(
    (d) => !META_TOOL_NAMES.has(d.name) && d.annotations?.readOnlyHint !== true,
  );
  const canChangeState = isCodeMode || hasWritableTool;

  const system = [
    SYSTEM_PROMPT,
    serverInstructions,
    canChangeState ? PLAN_MECHANISM_NOTE : null,
    strictAdmin ? STRICT_ADMIN_PROMPT : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  // Re-read the live tool list before each step so load_tools-enabled tools
  // become callable (discovery servers). Shared by both passes.
  const prepareStep = discovery
    ? async () => ({ activeTools: (await listToolsSafe(connection.client)).map((d) => d.name) })
    : undefined;

  const startedAt = Date.now();
  const recordUsage = (
    phase: CallPhase,
    totalUsage: {
      inputTokens?: number;
      outputTokens?: number;
      inputTokenDetails?: { cacheReadTokens?: number };
      outputTokenDetails?: { reasoningTokens?: number };
    },
  ) =>
    recordLlmUsage({
      kind: "complete",
      provider: resolved.providerKind,
      modelKind: "completion",
      modelId: resolved.completionModelId,
      modelName: resolved.modelName,
      pricing: resolved.pricing,
      tokens: {
        inputTokens: totalUsage.inputTokens,
        outputTokens: totalUsage.outputTokens,
        cachedInputTokens: totalUsage.inputTokenDetails?.cacheReadTokens,
        reasoningTokens: totalUsage.outputTokenDetails?.reasoningTokens,
      },
      latencyMs: Date.now() - startedAt,
      attribution: { phase, mcpServerId: connection.mcpServerId, mcpSessionId: sessionId },
    });
  // `createUIMessageStream` gives us a writer so the elicitation handler can
  // inject a `data-elicitation` part mid-tool-call; `writer.merge` folds the
  // model's own stream in alongside it.
  const stream = createUIMessageStream<PlaygroundUIMessage>({
    execute: async ({ writer }) => {
      streamWriter = writer;
      // Open the assistant message explicitly. createUIMessageStream emits no
      // start of its own, so without this the pre-merge data-plan writes form one
      // message and the act stream's own start opens a second (the duplicate Plan
      // block bug). The act stream below uses sendStart:false to join this one.
      writer.write({ type: "start" });

      // Route this turn: only plan when the request actually intends a change.
      let actMessages: ModelMessage[] = modelMessages;
      let needsPlan = false;
      if (canChangeState) {
        try {
          const { object } = await generateObject({
            model,
            schema: NEEDS_CHANGE_SCHEMA,
            system: PLAN_ROUTER_SYSTEM,
            messages: modelMessages,
          });
          needsPlan = object.needsChange;
        } catch (err) {
          log.warn({ err }, "plan router failed; skipping planning");
        }
      }

      // Planning pass: research + emit a plan against a PLAN-MODE connection —
      // read-only tools run for real, mutating tools keep their identity but
      // defer instead of executing (and a code-mode `run_code` member throws),
      // so the model can inspect live state and confirm argument shapes but
      // cannot mutate while planning. Activity streams into the `data-plan`
      // part; the plan text feeds the act pass. A failure is non-fatal —
      // execute anyway. `load_tools` during planning persists the session's
      // loaded set (Redis) like any connection — intentional: it's session
      // bookkeeping, not business state, and pre-enables the tools for the
      // act pass and later turns.
      if (needsPlan) {
        const steps: PlanStep[] = [];
        let planText = "";
        const emitPlan = (status: PlanUIData["status"]) =>
          writer.write({
            type: "data-plan",
            id: "plan",
            data: { status, plan: planText, steps: [...steps] },
          });
        emitPlan("planning");
        const planConn = await connectPlaygroundMcpClient({
          serverSlug,
          apiKeyId,
          sessionId,
          exposure: requestedExposure,
          onElicit,
          operator,
          locale,
          planMode: true,
          confirmMutations: strictAdmin,
        });
        try {
          // Live list = meta-tools + pins on a discovery surface. The AI SDK
          // needs every tool defined up front (`activeTools` only narrows), so
          // define from the act pass's full catalog — plan stubs don't change
          // tools/list metadata, only behavior — and execute via planConn.
          const planLiveDefs = await listToolsSafe(planConn.client);
          const planTools = buildAiSdkToolsFromDefs(planConn.client, toolDefs);
          const planInstructions = planConn.client.getInstructions();
          // Strict admin prompt rides along in the plan pass too — ambiguity
          // should surface as a clarifying question while planning, before any
          // act pass runs.
          const planSystem = [
            SYSTEM_PROMPT,
            planInstructions,
            strictAdmin ? STRICT_ADMIN_PROMPT : null,
            PLAN_INSTRUCTION,
          ]
            .filter(Boolean)
            .join("\n\n");
          // `tool-input-start` carries the call id as `id`; `tool-call` /
          // `tool-result` / `tool-error` carry it as `toolCallId` (same value).
          const addStep = (id: string, tool: string) => {
            if (!steps.some((s) => s.id === id)) {
              steps.push({ id, tool, state: "running" });
              emitPlan("planning");
            }
          };
          const planResult = streamText({
            model,
            system: planSystem,
            tools: planTools,
            activeTools: planLiveDefs.map((d) => d.name),
            prepareStep: discovery
              ? async () => ({
                  activeTools: (await listToolsSafe(planConn.client)).map((d) => d.name),
                })
              : undefined,
            stopWhen: stepCountIs(PLAN_MAX_STEPS),
            messages: modelMessages,
            onFinish: ({ totalUsage }) => recordUsage("mcp-chat-plan", totalUsage),
          });
          for await (const ev of planResult.fullStream) {
            if (ev.type === "text-delta") {
              planText += ev.text;
              emitPlan("planning");
            } else if (ev.type === "tool-input-start") {
              addStep(ev.id, ev.toolName);
            } else if (ev.type === "tool-call") {
              addStep(ev.toolCallId, ev.toolName);
            } else if (ev.type === "tool-result" || ev.type === "tool-error") {
              const s = steps.find((x) => x.id === ev.toolCallId);
              if (s) {
                if (ev.type === "tool-error") {
                  s.state = "error";
                } else {
                  // MCP tool failures come back as results with `isError`
                  // (incl. run_code sandbox throws), not as tool-error events.
                  const out = ev.output as AdapterToolOutput | undefined;
                  s.state = out?.deferred ? "deferred" : out?.isError ? "error" : "done";
                }
              }
              emitPlan("planning");
            }
          }
          planText = planText.trim();
          // The planning pass may end with a question for the user instead of
          // a plan (the strict prompt demands exactly that on ambiguity).
          // Classify before acting: a question must surface as the assistant's
          // answer and END the turn — running the act pass on it produces a
          // confused "there is no plan" reply.
          let readyToAct = planText.length > 0;
          if (readyToAct) {
            try {
              const { object } = await generateObject({
                model,
                schema: PLAN_GATE_SCHEMA,
                system: PLAN_GATE_SYSTEM,
                messages: [{ role: "user", content: planText }],
              });
              readyToAct = object.readyToAct;
            } catch (err) {
              log.warn({ err }, "plan gate failed; assuming the plan is executable");
            }
          }
          if (planText && !readyToAct) {
            // Move the text out of the Plan block (steps stay) and emit it as
            // the assistant's visible reply, in the model's own words/language.
            const questionText = planText;
            planText = "";
            emitPlan("ready");
            writer.write({ type: "text-start", id: "plan-question" });
            writer.write({ type: "text-delta", id: "plan-question", delta: questionText });
            writer.write({ type: "text-end", id: "plan-question" });
            await connection.close();
            return;
          }
          emitPlan("ready");
          if (planText) {
            actMessages = [
              ...modelMessages,
              { role: "assistant", content: planText },
              { role: "user", content: ACT_PROMPT },
            ];
          }
        } catch (err) {
          log.warn({ err }, "plan pass failed; proceeding directly to act");
          emitPlan("ready");
        } finally {
          await planConn.close();
        }
      }

      const result = streamText({
        model,
        system,
        tools,
        activeTools,
        prepareStep,
        stopWhen: stepCountIs(MAX_STEPS),
        messages: actMessages,
        onFinish: async ({ totalUsage }) => {
          await recordUsage("mcp-chat-synth", totalUsage);
          await connection.close();
        },
        onError: async ({ error }) => {
          log.error({ err: error }, "mcp playground chat stream error");
          await connection.close();
        },
      });
      // sendStart:false — the start was emitted above, so the answer joins the
      // same assistant message as the plan instead of opening a second one.
      writer.merge(result.toUIMessageStream({ sendStart: false }));
    },
  });

  return createUIMessageStreamResponse({ stream });
}
