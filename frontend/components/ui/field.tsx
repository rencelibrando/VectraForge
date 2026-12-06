"use client"

import * as React from "react"
import {
  Field as FieldPrimitive,
  FieldDescription as FieldDescriptionPrimitive,
  FieldError as FieldErrorPrimitive,
  FieldLabel as FieldLabelPrimitive,
  FieldLegend as FieldLegendPrimitive,
  FieldSet as FieldSetPrimitive,
} from "@ui-sdk/react/field"
import { cn } from "@/lib/utils"

function Field({
  className,
  ...props
}: React.ComponentProps<typeof FieldPrimitive>) {
  return (
    <FieldPrimitive
      className={cn("flex flex-col gap-1.5 min-w-0", className)}
      {...props}
    />
  )
}

function FieldLabel({
  className,
  ...props
}: React.ComponentProps<typeof FieldLabelPrimitive>) {
  return (
    <FieldLabelPrimitive
      className={cn(
        "text-xs font-medium leading-none text-foreground select-none data-disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
}

function FieldDescription({
  className,
  ...props
}: React.ComponentProps<typeof FieldDescriptionPrimitive>) {
  return (
    <FieldDescriptionPrimitive
      className={cn("text-xs leading-relaxed text-muted-foreground", className)}
      {...props}
    />
  )
}

function FieldError({
  className,
  ...props
}: React.ComponentProps<typeof FieldErrorPrimitive>) {
  return (
    <FieldErrorPrimitive
      className={cn("text-xs font-medium text-destructive", className)}
      {...props}
    />
  )
}

function FieldSet({
  className,
  ...props
}: React.ComponentProps<typeof FieldSetPrimitive>) {
  return (
    <FieldSetPrimitive
      className={cn("flex flex-col gap-4 border-0 p-0 m-0 min-w-0", className)}
      {...props}
    />
  )
}

function FieldLegend({
  className,
  ...props
}: React.ComponentProps<typeof FieldLegendPrimitive>) {
  return (
    <FieldLegendPrimitive
      className={cn("text-sm font-semibold text-foreground p-0", className)}
      {...props}
    />
  )
}

export {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
}
