"use client";

import * as React from "react";
import {
  Autocomplete as AutocompletePrimitive,
  AutocompleteClear as AutocompleteClearPrimitive,
  AutocompleteContent as AutocompleteContentPrimitive,
  AutocompleteEmpty as AutocompleteEmptyPrimitive,
  AutocompleteGroup as AutocompleteGroupPrimitive,
  AutocompleteGroupLabel as AutocompleteGroupLabelPrimitive,
  AutocompleteInput as AutocompleteInputPrimitive,
  AutocompleteItem as AutocompleteItemPrimitive,
  AutocompleteItemText as AutocompleteItemTextPrimitive,
  AutocompleteLabel as AutocompleteLabelPrimitive,
  AutocompleteList as AutocompleteListPrimitive,
  AutocompleteSeparator as AutocompleteSeparatorPrimitive,
  AutocompleteStatus as AutocompleteStatusPrimitive,
  AutocompleteTrigger as AutocompleteTriggerPrimitive,
} from "@ui-sdk/react/autocomplete";
import { ChevronDown, X } from "lucide-react";
import { cn } from "@/lib/utils";

function Autocomplete(
  props: React.ComponentProps<typeof AutocompletePrimitive>
) {
  return <AutocompletePrimitive {...props} />;
}

function AutocompleteLabel({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteLabelPrimitive>) {
  return (
    <AutocompleteLabelPrimitive
      className={cn(
        "text-xs font-medium leading-none text-foreground peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
        className
      )}
      {...props}
    />
  );
}

function AutocompleteInput({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteInputPrimitive>) {
  return (
    <AutocompleteInputPrimitive
      className={cn(
        "h-8.5 w-full min-w-0 rounded-md border border-input bg-card px-2.5 py-1 text-sm text-foreground transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-muted/60 disabled:opacity-55 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20",
        className
      )}
      {...props}
    />
  );
}

function AutocompleteTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AutocompleteTriggerPrimitive>) {
  return (
    <AutocompleteTriggerPrimitive
      className={cn(
        "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50",
        className
      )}
      {...props}
    >
      {children ?? (
        <ChevronDown
          className="size-3.5 transition-transform data-open:rotate-180"
          aria-hidden="true"
        />
      )}
    </AutocompleteTriggerPrimitive>
  );
}

function AutocompleteClear({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AutocompleteClearPrimitive>) {
  return (
    <AutocompleteClearPrimitive
      className={cn(
        "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40",
        className
      )}
      {...props}
    >
      {children ?? <X className="size-3.5" aria-hidden="true" />}
    </AutocompleteClearPrimitive>
  );
}

function AutocompleteContent({
  className,
  sideOffset = 4,
  ...props
}: React.ComponentProps<typeof AutocompleteContentPrimitive>) {
  return (
    <AutocompleteContentPrimitive
      sideOffset={sideOffset}
      className={cn(
        "z-50 max-h-72 min-w-[var(--anchor-width)] max-w-[min(92vw,32rem)] overflow-hidden rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md outline-none",
        className
      )}
      {...props}
    />
  );
}

function AutocompleteList({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteListPrimitive>) {
  return (
    <AutocompleteListPrimitive
      className={cn(
        "flex max-h-60 flex-col gap-0.5 overflow-y-auto overscroll-contain",
        className
      )}
      {...props}
    />
  );
}

function AutocompleteItem({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteItemPrimitive>) {
  return (
    <AutocompleteItemPrimitive
      className={cn(
        "relative flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-[5px] px-2 py-1.5 text-xs text-popover-foreground outline-none select-none data-highlighted:bg-muted data-highlighted:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
}

function AutocompleteEmpty({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteEmptyPrimitive>) {
  return (
    <AutocompleteEmptyPrimitive
      className={cn(
        "px-2.5 py-3 text-center text-xs text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

function AutocompleteStatus({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteStatusPrimitive>) {
  return (
    <AutocompleteStatusPrimitive
      className={cn(
        "border-t border-border px-2.5 py-1.5 text-[11px] text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

function AutocompleteGroup({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteGroupPrimitive>) {
  return (
    <AutocompleteGroupPrimitive className={cn("py-0.5", className)} {...props} />
  );
}

function AutocompleteGroupLabel({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteGroupLabelPrimitive>) {
  return (
    <AutocompleteGroupLabelPrimitive
      className={cn(
        "px-2 py-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase",
        className
      )}
      {...props}
    />
  );
}

function AutocompleteSeparator({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteSeparatorPrimitive>) {
  return (
    <AutocompleteSeparatorPrimitive
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

const AutocompleteItemText = AutocompleteItemTextPrimitive;

export {
  Autocomplete,
  AutocompleteClear,
  AutocompleteContent,
  AutocompleteEmpty,
  AutocompleteGroup,
  AutocompleteGroupLabel,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteItemText,
  AutocompleteLabel,
  AutocompleteList,
  AutocompleteSeparator,
  AutocompleteStatus,
  AutocompleteTrigger,
};
