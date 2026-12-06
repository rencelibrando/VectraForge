import { renderElement, type PartProps } from "@ui-sdk/react/primitive"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-md border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:outline-none [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-border/60 bg-muted text-foreground",
        destructive: "border-destructive/30 bg-destructive-soft text-destructive",
        success: "border-green/30 bg-green-soft text-green",
        warning: "border-gold/30 bg-gold-soft text-gold",
        info: "border-blue-text/30 bg-blue-soft text-blue-text",
        outline: "border-border bg-transparent text-foreground",
        ghost: "border-transparent bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
        link: "border-transparent text-primary underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: PartProps<"span"> & VariantProps<typeof badgeVariants>) {
  return renderElement(
    "span",
    {
      "data-slot": "badge",
      "data-variant": variant ?? "default",
      className: cn(badgeVariants({ variant }), className),
      ...props,
    },
    render
  )
}

export { Badge, badgeVariants }
