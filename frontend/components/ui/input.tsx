"use client"

import * as React from "react"
import {
  Input as InputPrimitive,
  InputClear as InputClearPrimitive,
  InputGroup as InputGroupPrimitive,
} from "@ui-sdk/react/input"
import { cn } from "@/lib/utils"

type BaseInputProps = Omit<
  React.ComponentProps<typeof InputPrimitive>,
  "value" | "defaultValue"
> & {
  value?: string | number
  defaultValue?: string | number
}

function Input({
  className,
  type,
  value,
  defaultValue,
  ...props
}: BaseInputProps) {
  const normalizedValue =
    typeof value === "number" ? String(value) : value
  const normalizedDefault =
    typeof defaultValue === "number" ? String(defaultValue) : defaultValue

  return (
    <InputPrimitive
      type={type}
      value={normalizedValue}
      defaultValue={normalizedDefault}
      className={cn(
        "h-8.5 w-full min-w-0 rounded-md border border-input bg-card px-2.5 py-1 text-sm text-foreground transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-xs file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-muted/60 disabled:opacity-55 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20",
        className
      )}
      {...props}
    />
  )
}

function InputGroup({
  className,
  ...props
}: React.ComponentProps<typeof InputGroupPrimitive>) {
  return (
    <InputGroupPrimitive
      className={cn(
        "flex h-8.5 w-full min-w-0 items-center gap-1.5 rounded-md border border-input bg-card px-2.5 text-sm text-foreground transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/35 [&_[data-slot=input]]:h-full [&_[data-slot=input]]:border-0 [&_[data-slot=input]]:bg-transparent [&_[data-slot=input]]:px-0 [&_[data-slot=input]]:focus-visible:ring-0",
        className
      )}
      {...props}
    />
  )
}

function InputClear({
  className,
  ...props
}: React.ComponentProps<typeof InputClearPrimitive>) {
  return (
    <InputClearPrimitive
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:outline-none cursor-pointer",
        className
      )}
      {...props}
    />
  )
}

export { Input, InputClear, InputGroup }
