/**
 * Operator → domain (`dept:*` collection tag) membership store. Backs the
 * `scoped_editor` blast-radius tier — see `src/lib/auth/domain-scope.ts` for how
 * these rows are resolved into a per-request collection scope.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { resourceTag, userDomain } from "@/lib/db/schema";
import { DOMAIN_KEY_PREFIX } from "@/lib/auth/domain-scope";

/** The `dept:*` keys an operator owns. */
export async function listUserDomainKeys(userId: string): Promise<string[]> {
  const rows = await db
    .select({ key: userDomain.domainKey })
    .from(userDomain)
    .where(eq(userDomain.userId, userId));
  return rows.map((r) => r.key).sort();
}

/**
 * Replace an operator's domains wholesale. Keys are normalised to the `dept:*`
 * namespace (a bare `hr` becomes `dept:hr`) and de-duplicated; blanks are
 * dropped. Returns the stored keys.
 */
export async function setUserDomains(userId: string, keys: string[]): Promise<string[]> {
  const normalised = [
    ...new Set(
      keys
        .map((k) => k.trim().toLowerCase())
        .filter((k) => k.length > 0)
        .map((k) => (k.startsWith(DOMAIN_KEY_PREFIX) ? k : `${DOMAIN_KEY_PREFIX}${k}`)),
    ),
  ];
  await db.transaction(async (tx) => {
    await tx.delete(userDomain).where(eq(userDomain.userId, userId));
    if (normalised.length > 0) {
      await tx.insert(userDomain).values(normalised.map((domainKey) => ({ userId, domainKey })));
    }
  });
  return normalised.sort();
}

/** Distinct `dept:*` domain keys in use across collections (for the assign picker). */
export async function listKnownDomainKeys(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ key: resourceTag.key })
    .from(resourceTag)
    .where(eq(resourceTag.resourceType, "collection"));
  return rows
    .map((r) => r.key)
    .filter((k) => k.startsWith(DOMAIN_KEY_PREFIX))
    .sort();
}
