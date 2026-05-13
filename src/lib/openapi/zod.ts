/**
 * Side-effecting module: extends Zod with `.openapi({...})` chain so the
 * shared schemas can carry OpenAPI metadata directly. Must be imported
 * exactly once at startup — both `registry.ts` and `spec.ts` re-export
 * the patched `z` from here so consumers don't accidentally import a
 * pre-extension copy.
 */
import { extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

extendZodWithOpenApi(z);

export { z };
