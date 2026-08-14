/**
 * The template registry died with the configured-endpoint generation — every
 * served surface derives its tools at request time (`src/lib/runtime/`, the
 * system mounts, the openwebui-admin mount). This module remains as an empty
 * side-effect import target so historical `import "@/mcp-templates"` lines
 * stay valid, and as the home of `shared/file-tools.ts` (the runtime file
 * cluster's def builder).
 */
export {};
