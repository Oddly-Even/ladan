/**
 * OpenWebUI admin tool kind. One kind (`openwebui_op`) backs every operation in
 * the `src/lib/openwebui/ops.ts` registry (models, prompts, assistant, banner):
 * the `openwebui-models`
 * template materializes one def per registry entry (carrying the op name + the
 * `openwebui_connection` id), and the builder looks the entry up by name to
 * wire its input schema + handler. See `./build.ts`.
 */
export const OPENWEBUI_OP_KIND = "openwebui_op" as const;
