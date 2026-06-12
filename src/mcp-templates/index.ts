/**
 * Barrel that registers every built-in MCP template. Importing this module
 * has the side-effect of populating the template registry, so any code
 * path that materializes a template-backed server (the `/mcp/{slug}` route,
 * the `/mcp-servers` UI) imports this once to force registration.
 *
 * Adding a new template = add a file in this directory + add an import +
 * registerMcpTemplate line below.
 */
import { registerMcpTemplate } from "@/lib/mcp/templates";
import knowledge from "./knowledge";
import fileWorkbench from "./file-workbench";
import audioTranscription from "./audio-transcription";
import grounding from "./grounding";
import openEplatform from "./open-eplatform";
import feeds from "./feeds";
import dataportal from "./dataportal";
import management from "./management";
import openwebuiModels from "./openwebui-models";
import appsDemo from "./apps-demo";

registerMcpTemplate(knowledge);
registerMcpTemplate(fileWorkbench);
registerMcpTemplate(audioTranscription);
registerMcpTemplate(grounding);
registerMcpTemplate(openEplatform);
registerMcpTemplate(feeds);
registerMcpTemplate(dataportal);
registerMcpTemplate(management);
registerMcpTemplate(openwebuiModels);

// apps-demo is a development aid for exercising the MCP Apps flow; keep it
// out of production so it never appears in the operator's template list.
if (process.env.NODE_ENV !== "production") {
  registerMcpTemplate(appsDemo);
}
