"use client";

import * as React from "react";
import {
  SegmentedControl as SegmentedControlPrimitive,
  SegmentedControlIndicator as SegmentedControlIndicatorPrimitive,
  SegmentedControlItem as SegmentedControlItemPrimitive,
} from "@ui-sdk/react/segmented-control";
import { cn } from "@/lib/utils";

function SegmentedControl<T extends string = string>({
  className,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof SegmentedControlPrimitive<T>>,
  "children"
> & {
  children?: React.ReactNode;
}) {
  return (
    <SegmentedControlPrimitive<T>
      className={cn(
        "relative isolate inline-flex items-center gap-0.5 rounded-md border border-border bg-muted/60 p-0.5",
        className
      )}
      {...props}
    >
      <SegmentedControlIndicator />
      {children}
    </SegmentedControlPrimitive>
  );
}

function SegmentedControlIndicator({
  className,
  ...props
}: React.ComponentProps<typeof SegmentedControlIndicatorPrimitive>) {
  return (
    <SegmentedControlIndicatorPrimitive
      className={cn(
        "pointer-events-none absolute rounded-[5px] border border-border/80 bg-card shadow-none transition-[left,top,width,height] duration-150 ease-out",
        className
      )}
      {...props}
    />
  );
}

function SegmentedControlItem({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SegmentedControlItemPrimitive> & {
  size?: "sm" | "default";
}) {
  return (
    <SegmentedControlItemPrimitive
      data-size={size}
      className={cn(
        "relative z-10 inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] border-0 bg-transparent px-2.5 font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 data-[size=default]:h-7 data-[size=default]:text-xs data-[size=sm]:h-6 data-[size=sm]:px-2 data-[size=sm]:text-[11px] data-checked:text-foreground data-disabled:cursor-not-allowed data-disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0",
        className
      )}
      {...props}
    />
  );
}

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  disabled?: boolean;
}

interface SegmentedControlFieldProps<T extends string = string> {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<SegmentedOption<T>>;
  ariaLabel: string;
  size?: "sm" | "default";
  disabled?: boolean;
  className?: string;
  itemClassName?: string;
}

function SegmentedControlField<T extends string = string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  size = "default",
  disabled = false,
  className,
  itemClassName,
}: SegmentedControlFieldProps<T>) {
  return (
    <SegmentedControl<T>
      value={value}
      onValueChange={(next) => {
        if (next !== null && next !== undefined) {
          onValueChange(next);
        }
      }}
      aria-label={ariaLabel}
      disabled={disabled}
      className={className}
    >
      {options.map((opt) => (
        <SegmentedControlItem
          key={opt.value}
          value={opt.value}
          disabled={opt.disabled}
          size={size}
          className={itemClassName}
        >
          {opt.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

export {
  SegmentedControl,
  SegmentedControlField,
  SegmentedControlIndicator,
  SegmentedControlItem,
};
