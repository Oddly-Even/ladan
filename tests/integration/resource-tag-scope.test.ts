/**
 * The `resource_tag.scope` axis (content vs domain) that replaced the old
 * `dept:` key-prefix convention. Verifies the two scopes never bleed across each
 * other's surfaces: a content re-tag preserves domain tags, ABAC resolution
 * matches domain tags only, and the content-vocabulary usage view excludes
 * domain tags. `resource_tag.resourceId` has no FK, so synthetic UUIDs suffice.
 */
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { resourceTag } from "@/lib/db/schema";
import {
  addResourceTags,
  listResourceIdsByTagKeys,
  replaceResourceTags,
} from "@/lib/resource-tags";
import { tagUsageCounts } from "@/lib/tag-vocabulary";

describe("resource_tag scope", () => {
  it("isolates content and domain tags across every surface", async () => {
    const id = crypto.randomUUID();
    const suffix = id.slice(0, 8);
    const contentKey = `c-${suffix}`;
    const domainKey = `d-${suffix}`;

    await addResourceTags([
      { resourceType: "collection", resourceId: id, key: contentKey, label: "C", scope: "content" },
      { resourceType: "collection", resourceId: id, key: domainKey, label: "D", scope: "domain" },
    ]);

    // A content re-tag must leave the domain tag untouched.
    await replaceResourceTags("collection", id, [{ key: `${contentKey}-2`, label: "C2" }]);
    const rows = await db.select().from(resourceTag).where(eq(resourceTag.resourceId, id));
    const keyScopes = rows.map((r) => `${r.key}:${r.scope}`);
    expect(keyScopes).toContain(`${domainKey}:domain`);
    expect(keyScopes).toContain(`${contentKey}-2:content`);
    expect(keyScopes).not.toContain(`${contentKey}:content`); // old content tag replaced

    // ABAC resolution matches scope='domain' only.
    expect(await listResourceIdsByTagKeys("collection", [domainKey])).toContain(id);
    expect(await listResourceIdsByTagKeys("collection", [`${contentKey}-2`])).not.toContain(id);

    // The content-vocabulary usage view excludes domain tags.
    const usageKeys = new Set((await tagUsageCounts()).map((u) => u.key));
    expect(usageKeys.has(`${contentKey}-2`)).toBe(true);
    expect(usageKeys.has(domainKey)).toBe(false);
  });
});
