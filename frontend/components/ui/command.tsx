"use client";

import * as React from "react";
import {
  Command as CommandPrimitive,
  CommandEmpty as CommandEmptyPrimitive,
  CommandGroup as CommandGroupPrimitive,
  CommandGroupLabel as CommandGroupLabelPrimitive,
  CommandInput as CommandInputPrimitive,
  CommandItem as CommandItemPrimitive,
  CommandItemIcon as CommandItemIconPrimitive,
  CommandItemText as CommandItemTextPrimitive,
  CommandList as CommandListPrimitive,
  CommandSeparator as CommandSeparatorPrimitive,
  CommandShortcut as CommandShortcutPrimitive,
  CommandStatus as CommandStatusPrimitive,
} from "@ui-sdk/react/command";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";

function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      className={cn(
        "flex w-full flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground",
        className
      )}
      {...props}
    />
  );
}

function CommandInput({
  className,
  showIcon = true,
  ...props
}: React.ComponentProps<typeof CommandInputPrimitive> & {
  showIcon?: boolean;
}) {
  if (!showIcon) {
    return (
      <CommandInputPrimitive
        className={cn(
          "h-9 w-full border-0 border-b border-border bg-transparent px-3 text-sm text-foreground placeholder:text-muted-foreground outline-none",
          className
        )}
        {...props}
      />
    );
  }
  return (
    <div className="flex items-center gap-2 border-b border-border px-3 text-muted-foreground">
      <Search className="size-3.5 shrink-0" aria-hidden="true" />
      <CommandInputPrimitive
        className={cn(
          "h-9 w-full border-0 bg-transparent px-0 text-sm text-foreground placeholder:text-muted-foreground outline-none",
          className
        )}
        {...props}
      />
    </div>
  );
}

function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandListPrimitive>) {
  return (
    <CommandListPrimitive
      className={cn(
        "max-h-72 overflow-y-auto overscroll-contain p-1",
        className
      )}
      {...props}
    />
  );
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandEmptyPrimitive>) {
  return (
    <CommandEmptyPrimitive
      className={cn(
        "px-3 py-4 text-center text-xs text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandGroupPrimitive>) {
  return <CommandGroupPrimitive className={cn("py-0.5", className)} {...props} />;
}

function CommandGroupLabel({
  className,
  ...props
}: React.ComponentProps<typeof CommandGroupLabelPrimitive>) {
  return (
    <CommandGroupLabelPrimitive
      className={cn(
        "px-2 py-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase",
        className
      )}
      {...props}
    />
  );
}

function CommandItem({
  className,
  ...props
}: React.ComponentProps<typeof CommandItemPrimitive>) {
  return (
    <CommandItemPrimitive
      className={cn(
        "relative flex min-h-8 cursor-pointer items-center gap-2 rounded-[5px] px-2 py-1.5 text-xs sm:text-[13px] text-popover-foreground outline-none select-none data-highlighted:bg-muted data-highlighted:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
}

const CommandItemIcon = CommandItemIconPrimitive;
const CommandItemText = CommandItemTextPrimitive;
const CommandSeparator = CommandSeparatorPrimitive;
const CommandShortcut = CommandShortcutPrimitive;
const CommandStatus = CommandStatusPrimitive;

export {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandItemIcon,
  CommandItemText,
  CommandList,
  CommandSeparator,
  CommandShortcut,
  CommandStatus,
};
