import React from "react";

export interface SectionCardProps {
  /** 18px leading icon in the head (give it className="lead"). */
  icon?: React.ReactNode;
  title?: React.ReactNode;
  /** Right-aligned head action (button/link). */
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}

/** Bordered surface card (13px radius, soft shadow) for detail sections. */
export function SectionCard(props: SectionCardProps): JSX.Element;
