"use client"

import * as React from "react"
import { Button as ButtonPrimitive } from "@ui-sdk/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-md border text-xs sm:text-[13px] font-medium whitespace-nowrap transition-[color,background-color,border-color,opacity] duration-150 outline-none select-none cursor-pointer focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50 data-pending:opacity-80 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-']):not([class*='w-'])]:size-3.5",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground hover:bg-primary/90",
        outline:
          "border-border bg-card text-foreground hover:bg-muted/70 hover:text-foreground aria-expanded:bg-muted data-open:bg-muted",
        secondary:
          "border-border/70 bg-secondary text-secondary-foreground hover:bg-accent hover:text-foreground",
        ghost:
          "border-transparent bg-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground aria-expanded:bg-muted data-open:bg-muted",
        destructive:
          "border-destructive/30 bg-destructive-soft text-destructive hover:bg-destructive/20 focus-visible:border-destructive focus-visible:ring-destructive/30",
        link: "border-transparent bg-transparent text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-8 w-auto gap-1.5 px-3",
        xs: "h-6 w-auto gap-1 px-2 text-[11px] [&_svg:not([class*='size-']):not([class*='w-'])]:size-3",
        sm: "h-7.5 w-auto gap-1.5 px-2.5 text-xs",
        lg: "h-9 w-auto gap-2 px-3.5 text-sm",
        icon: "size-8 p-0",
        "icon-xs": "size-6 p-0 [&_svg:not([class*='size-']):not([class*='w-'])]:size-3",
        "icon-sm": "size-7 p-0",
        "icon-lg": "size-9 p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

type ButtonProps = React.ComponentProps<typeof ButtonPrimitive> &
  VariantProps<typeof buttonVariants>

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonProps) {
  return (
    <ButtonPrimitive
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}

export { Button, buttonVariants, type ButtonProps }
