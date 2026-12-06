"use client";

import * as React from "react";
import {
  Select as SelectPrimitive,
  SelectContent as SelectContentPrimitive,
  SelectEmpty as SelectEmptyPrimitive,
  SelectGroup as SelectGroupPrimitive,
  SelectGroupLabel as SelectGroupLabelPrimitive,
  SelectInput as SelectInputPrimitive,
  SelectItem as SelectItemPrimitive,
  SelectItemIndicator as SelectItemIndicatorPrimitive,
  SelectItemText as SelectItemTextPrimitive,
  SelectList as SelectListPrimitive,
  SelectSeparator as SelectSeparatorPrimitive,
  SelectTrigger as SelectTriggerPrimitive,
  SelectValue as SelectValuePrimitive,
  type SelectProps,
} from "@ui-sdk/react/select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

function Select<T = string, Multiple extends boolean | undefined = false>(
  props: SelectProps<T, Multiple>
) {
  return <SelectPrimitive<T, Multiple> {...props} />;
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: Omit<React.ComponentProps<typeof SelectTriggerPrimitive>, "children"> & {
  children?: React.ReactNode;
  size?: "sm" | "default";
}) {
  return (
    <SelectTriggerPrimitive
      data-size={size}
      className={cn(
        "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 py-1 text-sm text-foreground transition-[border-color,background-color,box-shadow] outline-none select-none after:hidden hover:border-ring/40 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 data-[size=default]:h-8 data-[size=sm]:h-7 data-[size=sm]:px-2 data-[size=sm]:text-xs data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <span className="min-w-0 flex-1 truncate text-left">{children}</span>
      <ChevronDown
        className="size-3.5 shrink-0 text-muted-foreground transition-transform data-open:rotate-180"
        aria-hidden="true"
      />
    </SelectTriggerPrimitive>
  );
}

function SelectValue(
  props: React.ComponentProps<typeof SelectValuePrimitive>
) {
  return <SelectValuePrimitive {...props} />;
}

function SelectContent({
  className,
  children,
  sideOffset = 4,
  alignItemWithTrigger = false,
  ...props
}: React.ComponentProps<typeof SelectContentPrimitive>) {
  return (
    <SelectContentPrimitive
      sideOffset={sideOffset}
      alignItemWithTrigger={alignItemWithTrigger}
      className={cn(
        "z-50 max-h-72 min-w-[var(--anchor-width)] max-w-[min(92vw,28rem)] overflow-y-auto overscroll-contain rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md outline-none",
        className
      )}
      {...props}
    >
      {children}
    </SelectContentPrimitive>
  );
}

function SelectList({
  className,
  ...props
}: React.ComponentProps<typeof SelectListPrimitive>) {
  return (
    <SelectListPrimitive
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
}

function SelectInput({
  className,
  ...props
}: React.ComponentProps<typeof SelectInputPrimitive>) {
  return (
    <SelectInputPrimitive
      className={cn(
        "mb-1 h-8 w-full border-0 border-b border-border bg-transparent px-2 text-xs text-foreground placeholder:text-muted-foreground outline-none",
        className
      )}
      {...props}
    />
  );
}

function SelectEmpty({
  className,
  ...props
}: React.ComponentProps<typeof SelectEmptyPrimitive>) {
  return (
    <SelectEmptyPrimitive
      className={cn("px-2.5 py-2 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

function SelectGroup(
  props: React.ComponentProps<typeof SelectGroupPrimitive>
) {
  return <SelectGroupPrimitive {...props} />;
}

function SelectGroupLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectGroupLabelPrimitive>) {
  return (
    <SelectGroupLabelPrimitive
      className={cn(
        "px-2 py-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase",
        className
      )}
      {...props}
    />
  );
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectSeparatorPrimitive>) {
  return (
    <SelectSeparatorPrimitive
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function SelectItem<T = string>({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SelectItemPrimitive<T>>, "children"> & {
  children?: React.ReactNode;
}) {
  return (
    <SelectItemPrimitive<T>
      className={cn(
        "relative flex min-h-7.5 w-full cursor-pointer items-center justify-between gap-2 rounded-[5px] px-2 py-1 text-xs sm:text-[13px] text-popover-foreground outline-none select-none data-highlighted:bg-muted data-highlighted:text-foreground data-selected:font-medium data-disabled:pointer-events-none data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SelectItemTextPrimitive className="min-w-0 flex-1 truncate">
        {children}
      </SelectItemTextPrimitive>
      <SelectItemIndicatorPrimitive className="ml-auto flex shrink-0 items-center text-primary before:hidden">
        <Check className="size-3.5" aria-hidden="true" />
      </SelectItemIndicatorPrimitive>
    </SelectItemPrimitive>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

const EMPTY_SENTINEL = "__vf_empty__";

interface SelectFieldProps {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: ReadonlyArray<SelectOption>;
  placeholder?: string;
  disabled?: boolean;
  size?: "sm" | "default";
  className?: string;
  triggerClassName?: string;
  ariaLabel?: string;
}

function SelectField({
  id,
  value,
  onValueChange,
  options,
  placeholder = "Select an option",
  disabled = false,
  size = "default",
  className,
  triggerClassName,
  ariaLabel,
}: SelectFieldProps) {
  const encode = (val: string) => (val === "" ? EMPTY_SENTINEL : val);
  const decode = (val: string | null) =>
    val === null || val === EMPTY_SENTINEL ? "" : val;

  const encodedItems = React.useMemo(
    () =>
      options.map((opt) => ({
        value: encode(opt.value),
        label: opt.label,
        disabled: opt.disabled,
      })),
    [options]
  );

  return (
    <div className={cn("min-w-0", className)}>
      <Select<string, false>
        items={encodedItems}
        value={encode(value)}
        onValueChange={(next) => onValueChange(decode(next))}
        disabled={disabled}
      >
        <SelectTrigger
          id={id}
          size={size}
          aria-label={ariaLabel}
          className={triggerClassName}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((opt) => (
            <SelectItem
              key={opt.value || EMPTY_SENTINEL}
              value={encode(opt.value)}
              label={opt.label}
              disabled={opt.disabled}
            >
              {opt.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export {
  Select,
  SelectContent,
  SelectEmpty,
  SelectField,
  SelectGroup,
  SelectGroupLabel,
  SelectInput,
  SelectItem,
  SelectList,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
