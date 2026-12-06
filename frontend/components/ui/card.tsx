import { renderElement, type PartProps } from "@ui-sdk/react/primitive"
import { cn } from "@/lib/utils"

function Card({
  className,
  size = "default",
  render,
  ...props
}: PartProps<"div"> & { size?: "default" | "sm" }) {
  return renderElement(
    "div",
    {
      "data-slot": "card",
      "data-size": size,
      className: cn(
        "group/card flex flex-col gap-(--card-spacing) overflow-hidden rounded-lg border border-border bg-card py-(--card-spacing) text-sm text-card-foreground [--card-spacing:--spacing(4)] has-data-[slot=card-footer]:pb-0 data-[size=sm]:[--card-spacing:--spacing(3)] data-[size=sm]:has-data-[slot=card-footer]:pb-0",
        className
      ),
      ...props,
    },
    render
  )
}

function CardHeader({ className, render, ...props }: PartProps<"div">) {
  return renderElement(
    "div",
    {
      "data-slot": "card-header",
      className: cn(
        "group/card-header grid auto-rows-min items-start gap-1 px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)",
        className
      ),
      ...props,
    },
    render
  )
}

function CardTitle({ className, render, ...props }: PartProps<"div">) {
  return renderElement(
    "div",
    {
      "data-slot": "card-title",
      className: cn(
        "font-heading text-sm leading-snug font-semibold text-foreground",
        className
      ),
      ...props,
    },
    render
  )
}

function CardDescription({ className, render, ...props }: PartProps<"div">) {
  return renderElement(
    "div",
    {
      "data-slot": "card-description",
      className: cn("text-xs leading-relaxed text-muted-foreground", className),
      ...props,
    },
    render
  )
}

function CardAction({ className, render, ...props }: PartProps<"div">) {
  return renderElement(
    "div",
    {
      "data-slot": "card-action",
      className: cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className
      ),
      ...props,
    },
    render
  )
}

function CardContent({ className, render, ...props }: PartProps<"div">) {
  return renderElement(
    "div",
    {
      "data-slot": "card-content",
      className: cn("px-(--card-spacing)", className),
      ...props,
    },
    render
  )
}

function CardFooter({ className, render, ...props }: PartProps<"div">) {
  return renderElement(
    "div",
    {
      "data-slot": "card-footer",
      className: cn(
        "flex items-center border-t border-border bg-muted/25 p-(--card-spacing)",
        className
      ),
      ...props,
    },
    render
  )
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
