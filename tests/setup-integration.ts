import { beforeEach } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { invalidateActiveConfigRegistry } from "@/lib/config-engine/active-registry";
import { clearTemplateResolutionCache } from "@/lib/mcp/templates/materialize";

beforeEach(async () => {
  invalidateActiveConfigRegistry();
  clearTemplateResolutionCache();
  await db.execute(sql`TRUNCATE config_version RESTART IDENTITY CASCADE`);
});
