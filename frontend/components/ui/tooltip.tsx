"use client";

import * as React from "react";
import {
  Tooltip as TooltipPrimitive,
  TooltipContent as TooltipContentPrimitive,
  TooltipTrigger as TooltipTriggerPrimitive,
} from "@ui-sdk/react/tooltip";
import { cn } from "@/lib/utils";

function TooltipProvider({
  children,
}: {
  delay?: number;
  children: React.ReactNode;
}) {
  return <>{children}</>;
}

function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive>) {
  return <TooltipPrimitive {...props} />;
}

function TooltipTrigger({
  className,
  render,
  ...props
}: React.ComponentProps<typeof TooltipTriggerPrimitive>) {
  return (
    <TooltipTriggerPrimitive
      render={render}
      className={cn(
        !render &&
          "inline-flex h-auto border-0 bg-transparent p-0 text-inherit hover:bg-transparent",
        className
      )}
      {...props}
    />
  );
}

function TooltipContent({
  className,
  side = "top",
  sideOffset = 6,
  align = "center",
  alignOffset = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipContentPrimitive>) {
  const hasCustomMaxWidth =
    typeof className === "string" && /\bmax-w-/.test(className);

  return (
    <TooltipContentPrimitive
      side={side}
      sideOffset={sideOffset}
      align={align}
      alignOffset={alignOffset}
      className={cn(
        "z-50 inline-flex w-fit items-center gap-1.5 rounded-md bg-foreground px-2.5 py-1 text-xs text-background shadow-sm",
        !hasCustomMaxWidth && "max-w-xs",
        className
      )}
      {...props}
    >
      {children}
    </TooltipContentPrimitive>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
