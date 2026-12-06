"use client";

import * as React from "react";
import {
  Menu as MenuPrimitive,
  MenuCheckboxItem as MenuCheckboxItemPrimitive,
  MenuContent as MenuContentPrimitive,
  MenuGroup as MenuGroupPrimitive,
  MenuGroupLabel as MenuGroupLabelPrimitive,
  MenuItem as MenuItemPrimitive,
  MenuItemIndicator as MenuItemIndicatorPrimitive,
  MenuRadioGroup as MenuRadioGroupPrimitive,
  MenuRadioItem as MenuRadioItemPrimitive,
  MenuSeparator as MenuSeparatorPrimitive,
  MenuShortcut as MenuShortcutPrimitive,
  MenuSub as MenuSubPrimitive,
  MenuSubContent as MenuSubContentPrimitive,
  MenuSubTrigger as MenuSubTriggerPrimitive,
  MenuTrigger as MenuTriggerPrimitive,
} from "@ui-sdk/react/menu";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";

function DropdownMenu(props: React.ComponentProps<typeof MenuPrimitive>) {
  return <MenuPrimitive {...props} />;
}

function DropdownMenuPortal({ children }: { children?: React.ReactNode }) {
  return <>{children}</>;
}

function DropdownMenuTrigger({
  className,
  render,
  ...props
}: React.ComponentProps<typeof MenuTriggerPrimitive>) {
  return (
    <MenuTriggerPrimitive
      render={render}
      className={cn(
        !render &&
          "inline-flex h-auto border-0 bg-transparent p-0 text-foreground hover:bg-transparent",
        className
      )}
      {...props}
    />
  );
}

function DropdownMenuContent({
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  className,
  ...props
}: React.ComponentProps<typeof MenuContentPrimitive>) {
  return (
    <MenuContentPrimitive
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      className={cn(
        "z-50 max-h-(--available-height) min-w-40 overflow-x-hidden overflow-y-auto rounded-md border border-border bg-popover p-1 text-xs sm:text-[13px] text-popover-foreground shadow-md outline-none",
        className
      )}
      {...props}
    />
  );
}

function DropdownMenuGroup(
  props: React.ComponentProps<typeof MenuGroupPrimitive>
) {
  return <MenuGroupPrimitive {...props} />;
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof MenuGroupLabelPrimitive> & {
  inset?: boolean;
}) {
  return (
    <MenuGroupLabelPrimitive
      data-inset={inset || undefined}
      className={cn(
        "px-2 py-1 text-[11px] font-medium text-muted-foreground data-inset:pl-7",
        className
      )}
      {...props}
    />
  );
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  destructive,
  onClick,
  onSelect,
  ...props
}: React.ComponentProps<typeof MenuItemPrimitive> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  const isDestructive = destructive ?? variant === "destructive";
  return (
    <MenuItemPrimitive
      destructive={isDestructive}
      data-inset={inset || undefined}
      data-variant={isDestructive ? "destructive" : "default"}
      onClick={onClick}
      onSelect={(event) => {
        onSelect?.(event);
        if (
          !onSelect &&
          onClick &&
          typeof KeyboardEvent !== "undefined" &&
          event instanceof KeyboardEvent
        ) {
          onClick(event as unknown as React.MouseEvent<HTMLDivElement>);
        }
      }}
      className={cn(
        "group/dropdown-menu-item relative flex min-h-7.5 cursor-pointer items-center gap-2 rounded-[5px] px-2 py-1 text-xs sm:text-[13px] text-popover-foreground outline-none select-none data-inset:pl-7 data-highlighted:bg-muted data-highlighted:text-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:data-highlighted:bg-destructive-soft data-[variant=destructive]:data-highlighted:text-destructive data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        className
      )}
      {...props}
    />
  );
}

function DropdownMenuSub(props: React.ComponentProps<typeof MenuSubPrimitive>) {
  return <MenuSubPrimitive {...props} />;
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: Omit<React.ComponentProps<typeof MenuSubTriggerPrimitive>, "children"> & {
  children?: React.ReactNode;
  inset?: boolean;
}) {
  return (
    <MenuSubTriggerPrimitive
      data-inset={inset || undefined}
      className={cn(
        "flex min-h-7.5 cursor-pointer items-center gap-2 rounded-[5px] px-2 py-1 text-xs sm:text-[13px] text-popover-foreground outline-none select-none after:hidden data-inset:pl-7 data-highlighted:bg-muted data-open:bg-muted [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon strokeWidth={1.75} className="ml-auto size-3.5 text-muted-foreground" />
    </MenuSubTriggerPrimitive>
  );
}

function DropdownMenuSubContent({
  align = "start",
  alignOffset = -3,
  side = "right",
  sideOffset = 2,
  className,
  ...props
}: React.ComponentProps<typeof MenuSubContentPrimitive>) {
  return (
    <MenuSubContentPrimitive
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      className={cn(
        "z-50 min-w-36 rounded-md border border-border bg-popover p-1 text-xs sm:text-[13px] text-popover-foreground shadow-md outline-none",
        className
      )}
      {...props}
    />
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  ...props
}: Omit<React.ComponentProps<typeof MenuCheckboxItemPrimitive>, "children"> & {
  children?: React.ReactNode;
  inset?: boolean;
}) {
  return (
    <MenuCheckboxItemPrimitive
      checked={checked}
      data-inset={inset || undefined}
      className={cn(
        "relative flex min-h-7.5 cursor-pointer items-center gap-2 rounded-[5px] py-1 pr-2 pl-7 text-xs sm:text-[13px] text-popover-foreground outline-none select-none data-highlighted:bg-muted data-highlighted:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        className
      )}
      {...props}
    >
      <MenuItemIndicatorPrimitive className="pointer-events-none absolute left-2 flex items-center justify-center text-primary before:hidden">
        <CheckIcon className="size-3.5" />
      </MenuItemIndicatorPrimitive>
      {children}
    </MenuCheckboxItemPrimitive>
  );
}

function DropdownMenuRadioGroup<T extends string = string>(
  props: React.ComponentProps<typeof MenuRadioGroupPrimitive<T>>
) {
  return <MenuRadioGroupPrimitive<T> {...props} />;
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: Omit<React.ComponentProps<typeof MenuRadioItemPrimitive>, "children"> & {
  children?: React.ReactNode;
  inset?: boolean;
}) {
  return (
    <MenuRadioItemPrimitive
      data-inset={inset || undefined}
      className={cn(
        "relative flex min-h-7.5 cursor-pointer items-center gap-2 rounded-[5px] py-1 pr-2 pl-7 text-xs sm:text-[13px] text-popover-foreground outline-none select-none data-highlighted:bg-muted data-highlighted:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        className
      )}
      {...props}
    >
      <MenuItemIndicatorPrimitive className="pointer-events-none absolute left-2 flex items-center justify-center text-primary before:hidden">
        <CheckIcon className="size-3.5" />
      </MenuItemIndicatorPrimitive>
      {children}
    </MenuRadioItemPrimitive>
  );
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof MenuSeparatorPrimitive>) {
  return (
    <MenuSeparatorPrimitive
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({
  className,
  ...props
}: React.ComponentProps<typeof MenuShortcutPrimitive>) {
  return (
    <MenuShortcutPrimitive
      className={cn(
        "ml-auto text-[11px] tracking-widest text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
};
