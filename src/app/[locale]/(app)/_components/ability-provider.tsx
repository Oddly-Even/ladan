"use client";

import { useMemo } from "react";
import { AbilityProvider } from "@casl/react";

import { abilityForRole, type UserRole } from "@/lib/auth/rbac";

/**
 * Hydrates the current operator's CASL ability into React context so client
 * components (`useAbility`, `<Can>`) can show/hide UI by capability. The
 * ability is a pure function of the role, so we pass the role string across
 * the server→client boundary and rebuild the ability here — no need to
 * serialize packed rules. This is UI affordance only; the authoritative
 * enforcement lives in the server gates (`src/lib/auth/authz.ts`).
 */
export function OperatorAbilityProvider({
  role,
  children,
}: {
  role: UserRole;
  children: React.ReactNode;
}) {
  const ability = useMemo(() => abilityForRole(role), [role]);
  return <AbilityProvider value={ability}>{children}</AbilityProvider>;
}
