"use client";

import { cn } from "@/lib/utils";

/**
 * Inline field-level validation message. The accessible alternative to
 * toast-only validation: pair it with an input that sets `aria-invalid` and
 * `aria-describedby={id}` so assistive tech announces the error and ties it to
 * the field. Renders nothing when there's no message, so it can sit
 * unconditionally under a field. Server/submit failures still belong in a
 * `toast`; this is for client-side per-field validation.
 */
export function FieldError({
  id,
  message,
  className,
}: {
  id: string;
  message?: string | null;
  className?: string;
}) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className={cn("text-destructive text-xs", className)}>
      {message}
    </p>
  );
}
