import React from "react";

export interface TabItem {
  id: string;
  label: React.ReactNode;
  /** Optional live count rendered as a neutral badge. */
  count?: number;
}

export interface TabsProps {
  /** Tab definitions — strings or {id,label,count}. */
  tabs: (string | TabItem)[];
  /** Active tab id. */
  value: string;
  onChange?: (id: string) => void;
  className?: string;
}

/** Underline tab bar for detail pages (Anslut / Behörighet / Verktyg …). */
export function Tabs(props: TabsProps): JSX.Element;
