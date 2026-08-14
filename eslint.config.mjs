import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const config = [
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "out/**",
      "build/**",
      "next-env.d.ts",
      // Generated, minified MCP App view bundles — not source.
      "src/mcp-apps/*/generated/**",
      // Local git worktrees — each is linted from its own root.
      ".worktrees/**",
      // Local-only scratch (design handoffs, UI prototypes) — not part of the
      // repo. Drop anything that shouldn't be linted/committed in here.
      "design-tmp/**",
      // Vendored agent-skill reference material (e.g. the ladan-design skill's
      // React-via-Babel ui_kits) — diffed against, never imported as app code.
      ".claude/**",
      ".agents/**",
      ".github/skills/**",
    ],
  },
];

export default config;
