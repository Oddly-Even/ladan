"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";

/**
 * Thin client-component wrapper around `next-themes` so the root layout can
 * stay a server component. `attribute="class"` matches the `.dark` selector
 * the design tokens in `globals.css` are scoped to.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}
