/**
 * Pure DOM glue for the greeting-card MCP App view — deliberately free of the
 * `@modelcontextprotocol/ext-apps` SDK and any browser globals at module load
 * so it can be unit-tested in isolation. `entry.ts` wires a real `App` to it;
 * the SDK owns the postMessage protocol, this owns what the card shows.
 */
export const GREETING_TOOL_NAME = "show_greeting";

/** The slice of the SDK `App` this glue needs — kept minimal for testing. */
export type GreetingHost = {
  ontoolinput?: (params: { arguments?: unknown }) => void;
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  callServerTool: (params: {
    name: string;
    arguments?: Record<string, unknown>;
  }) => Promise<{ structuredContent?: unknown }>;
};

export function greetingFrom(structuredContent: unknown): string | undefined {
  const sc = structuredContent as { greeting?: unknown } | undefined;
  return typeof sc?.greeting === "string" ? sc.greeting : undefined;
}

export function attachGreetingApp(app: GreetingHost, doc: Document): void {
  const setMessage = (text: string) => {
    const el = doc.getElementById("message");
    if (el) el.textContent = text;
  };

  app.ontoolinput = (params) => {
    const name = (params.arguments as { name?: unknown } | undefined)?.name;
    if (typeof name === "string") setMessage(`Greeting ${name}…`);
  };

  app.ontoolresult = (params) => {
    const greeting = greetingFrom(params.structuredContent);
    if (greeting) setMessage(greeting);
  };

  const button = doc.getElementById("greet");
  button?.addEventListener("click", () => {
    const input = doc.getElementById("name") as HTMLInputElement | null;
    const name = input?.value || "world";
    void app.callServerTool({ name: GREETING_TOOL_NAME, arguments: { name } }).then((result) => {
      const greeting = greetingFrom(result.structuredContent);
      if (greeting) setMessage(greeting);
    });
  });
}
