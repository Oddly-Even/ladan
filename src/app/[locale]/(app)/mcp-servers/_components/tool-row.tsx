"use client";

/**
 * Settings-style rows for the config form's tool list, built on the `Item`
 * primitive: a toggleable tool row (title + mono wire-name badge(s) + visible
 * description + Switch, with an inline config footer when enabled) and a
 * locked row for the template's always-on core tools ("Alltid på" badge
 * instead of a switch). Rows live inside a shared bordered group container
 * rendered by the form, so they carry no ring of their own.
 */
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";

function WireNameBadge({ name }: { name: string }) {
  return (
    <Badge variant="outline" className="text-muted-foreground px-1.5 font-mono text-[10px]">
      {name}
    </Badge>
  );
}

export function ToolToggleRow({
  id,
  title,
  description,
  wireNames,
  checked,
  locked,
  disabled,
  onCheckedChange,
  alwaysOnLabel,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  wireNames: string[];
  checked: boolean;
  locked?: boolean;
  disabled?: boolean;
  onCheckedChange: (on: boolean) => void;
  /** Shown as a badge next to the (disabled) switch when `locked`. */
  alwaysOnLabel?: string;
  /** Expanded config area, rendered when the toggle is on. */
  children?: React.ReactNode;
}) {
  const single = wireNames.length === 1;
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>
          <Label htmlFor={id} className="cursor-pointer">
            {title}
          </Label>
          {single && wireNames[0] ? <WireNameBadge name={wireNames[0]} /> : null}
        </ItemTitle>
        {description ? (
          <ItemDescription className="text-[12px]">{description}</ItemDescription>
        ) : null}
        {!single && wireNames.length > 0 ? (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {wireNames.map((name) => (
              <WireNameBadge key={name} name={name} />
            ))}
          </div>
        ) : null}
      </ItemContent>
      <ItemActions className="self-start pt-0.5">
        {locked && alwaysOnLabel ? <Badge variant="secondary">{alwaysOnLabel}</Badge> : null}
        <Switch
          id={id}
          checked={checked}
          disabled={disabled || locked}
          onCheckedChange={onCheckedChange}
        />
      </ItemActions>
      {children ? (
        <ItemFooter className="border-border/60 mt-1.5 grid gap-4 border-t pt-3">
          {children}
        </ItemFooter>
      ) : null}
    </Item>
  );
}

export function CoreToolRow({
  title,
  wireName,
  alwaysOnLabel,
}: {
  title: string;
  wireName: string;
  alwaysOnLabel: string;
}) {
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>
          <span>{title}</span>
          <WireNameBadge name={wireName} />
        </ItemTitle>
      </ItemContent>
      <ItemActions>
        <Badge variant="secondary">{alwaysOnLabel}</Badge>
      </ItemActions>
    </Item>
  );
}
