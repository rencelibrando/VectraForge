"use client";

import * as React from "react";
import {
  Accordion as AccordionPrimitive,
  AccordionHeader as AccordionHeaderPrimitive,
  AccordionItem as AccordionItemPrimitive,
  AccordionPanel as AccordionPanelPrimitive,
  AccordionTrigger as AccordionTriggerPrimitive,
} from "@ui-sdk/react/accordion";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";

function Accordion({
  className,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive>) {
  return (
    <AccordionPrimitive
      className={cn(
        "flex w-full max-w-none flex-col border-t-0",
        className
      )}
      {...props}
    />
  );
}

function AccordionItem({
  className,
  ...props
}: React.ComponentProps<typeof AccordionItemPrimitive>) {
  return (
    <AccordionItemPrimitive
      className={cn("border-b border-border last:border-b-0", className)}
      {...props}
    />
  );
}

function AccordionTrigger({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof AccordionTriggerPrimitive>, "children"> & {
  children?: React.ReactNode;
}) {
  return (
    <AccordionHeaderPrimitive className="flex">
      <AccordionTriggerPrimitive
        className={cn(
          "group/accordion-trigger relative flex min-h-9 flex-1 cursor-pointer items-center justify-between gap-2 py-2.5 text-left text-[13px] font-medium text-foreground transition-colors outline-none after:hidden hover:text-foreground/80 focus-visible:ring-2 focus-visible:ring-ring/40 data-disabled:pointer-events-none data-disabled:opacity-50",
          className
        )}
        {...props}
      >
        {children}
        <ChevronDownIcon
          strokeWidth={1.75}
          className="pointer-events-none ml-auto size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-open/accordion-trigger:rotate-180"
        />
      </AccordionTriggerPrimitive>
    </AccordionHeaderPrimitive>
  );
}

function AccordionContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPanelPrimitive>) {
  return (
    <AccordionPanelPrimitive
      className={cn("pb-3 text-xs text-muted-foreground", className)}
      {...props}
    >
      {children}
    </AccordionPanelPrimitive>
  );
}

export {
  Accordion,
  AccordionContent,
  AccordionHeaderPrimitive as AccordionHeader,
  AccordionItem,
  AccordionPanelPrimitive as AccordionPanel,
  AccordionTrigger,
};
