import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const iconBadgeVariants = cva(
  "inline-flex items-center justify-center shrink-0 transition-colors duration-150 select-none border",
  {
    variants: {
      variant: {
        default: "border-primary/20 bg-primary/10 text-primary",
        amber: "border-gold/30 bg-gold-soft text-gold",
        emerald: "border-green/30 bg-green-soft text-green",
        indigo: "border-primary/25 bg-lavender text-primary",
        rose: "border-destructive/30 bg-destructive-soft text-destructive",
        sky: "border-blue-text/30 bg-blue-soft text-blue-text",
        muted: "border-border bg-muted text-muted-foreground",
        outline: "border-border bg-transparent text-foreground",
      },
      size: {
        xs: "h-6 w-6 rounded-md p-1",
        sm: "h-7.5 w-7.5 rounded-md p-1.5",
        md: "h-9 w-9 rounded-lg p-2",
        lg: "h-11 w-11 rounded-lg p-2.5",
        xl: "h-12 w-12 rounded-lg p-3",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  }
)

export interface IconBadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof iconBadgeVariants> {
  children: React.ReactNode
}

export function IconBadge({
  className,
  variant,
  size,
  children,
  ...props
}: IconBadgeProps) {
  return (
    <div
      className={cn(iconBadgeVariants({ variant, size }), className)}
      aria-hidden="true"
      {...props}
    >
      {children}
    </div>
  )
}

export { iconBadgeVariants }
