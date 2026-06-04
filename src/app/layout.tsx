import "./globals.css";
import type { Metadata } from "next";
import { Schibsted_Grotesk, IBM_Plex_Sans, IBM_Plex_Mono } from "next/font/google";
import { getLocale } from "next-intl/server";
import { cn } from "@/lib/utils";
import { ThemeProvider } from "@/components/theme-provider";

// "Falu" type system: Schibsted Grotesk (display) · IBM Plex Sans (body) ·
// IBM Plex Mono (labels/code). Plex families have no variable axis, so weights
// are enumerated; Schibsted Grotesk is a variable font.
const schibstedGrotesk = Schibsted_Grotesk({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  variable: "--font-heading",
});
const ibmPlexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-sans",
});
const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
});

// Per-page titles come from each route's `generateMetadata` (so they can be
// localized); the template here appends " · Ladan" so the tab reads e.g.
// "Källor · Ladan", and unset routes fall back to the bare "Ladan" default
// instead of a blank tab. "Ladan" is a product name and stays untranslated.
// `/api-docs` (the one non-locale UI route) sets its own title.
export const metadata: Metadata = {
  title: { default: "Ladan", template: "%s · Ladan" },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Routes under `[locale]` set the locale via middleware + setRequestLocale;
  // `/api-docs` (matcher-excluded) gets `routing.defaultLocale` from the
  // hasLocale fallback in `src/i18n/request.ts`.
  const locale = await getLocale();
  return (
    <html
      lang={locale}
      className={cn(
        "font-sans",
        schibstedGrotesk.variable,
        ibmPlexSans.variable,
        ibmPlexMono.variable,
      )}
      suppressHydrationWarning
    >
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
