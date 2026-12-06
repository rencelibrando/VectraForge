"use client";

import * as React from "react";
import {
  Checkbox as CheckboxPrimitive,
  CheckboxGroup as CheckboxGroupPrimitive,
  CheckboxIndicator as CheckboxIndicatorPrimitive,
} from "@ui-sdk/react/checkbox";
import { Check, Minus } from "lucide-react";
import { cn } from "@/lib/utils";

type CheckboxProps = Omit<
  React.ComponentProps<typeof CheckboxPrimitive>,
  "onCheckedChange" | "children"
> & {
  onCheckedChange?: (checked: boolean) => void;
  children?: React.ReactNode;
};

function Checkbox({
  className,
  children,
  onCheckedChange,
  ...props
}: CheckboxProps) {
  return (
    <CheckboxPrimitive
      onCheckedChange={
        onCheckedChange ? (next) => onCheckedChange(next === true) : undefined
      }
      className={cn(
        "peer relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-input bg-background text-primary-foreground transition-[background-color,border-color,box-shadow,opacity] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 aria-invalid:border-destructive data-checked:border-primary data-checked:bg-primary data-indeterminate:border-primary data-indeterminate:bg-primary data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      {children ?? (
        <CheckboxIndicatorPrimitive className="group/indicator flex items-center justify-center text-current before:hidden">
          <Check
            className="size-3 stroke-[2.5] group-data-indeterminate/indicator:hidden"
            aria-hidden="true"
          />
          <Minus
            className="hidden size-3 stroke-[2.5] group-data-indeterminate/indicator:block"
            aria-hidden="true"
          />
        </CheckboxIndicatorPrimitive>
      )}
    </CheckboxPrimitive>
  );
}

function CheckboxGroup({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxGroupPrimitive>) {
  return (
    <CheckboxGroupPrimitive
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  );
}

export { Checkbox, CheckboxGroup, CheckboxIndicatorPrimitive as CheckboxIndicator };
