"use client"

import * as React from "react"
import { Textarea as TextareaPrimitive } from "@ui-sdk/react/textarea"
import { cn } from "@/lib/utils"

type TextareaProps = Omit<
  React.ComponentProps<typeof TextareaPrimitive>,
  "value" | "defaultValue"
> & {
  value?: string | number
  defaultValue?: string | number
}

function Textarea({
  className,
  value,
  defaultValue,
  ...props
}: TextareaProps) {
  const normalizedValue =
    typeof value === "number" ? String(value) : value
  const normalizedDefault =
    typeof defaultValue === "number" ? String(defaultValue) : defaultValue

  return (
    <TextareaPrimitive
      value={normalizedValue}
      defaultValue={normalizedDefault}
      className={cn(
        "flex min-h-20 w-full min-w-0 rounded-md border border-input bg-card px-3 py-2 text-sm text-foreground transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-muted/60 disabled:opacity-55 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
