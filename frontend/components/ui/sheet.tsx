"use client";

import * as React from "react";
import {
  Drawer as DrawerPrimitive,
  DrawerBackdrop as DrawerBackdropPrimitive,
  DrawerClose as DrawerClosePrimitive,
  DrawerContent as DrawerContentPrimitive,
  DrawerDescription as DrawerDescriptionPrimitive,
  DrawerTitle as DrawerTitlePrimitive,
  DrawerTrigger as DrawerTriggerPrimitive,
  createDrawerController,
  type DrawerSide,
} from "@ui-sdk/react/drawer";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function extractChildSide(children: React.ReactNode): DrawerSide | undefined {
  let detected: DrawerSide | undefined;
  React.Children.forEach(children, (child) => {
    if (detected || !React.isValidElement(child)) return;
    const childProps = child.props as {
      side?: DrawerSide;
      children?: React.ReactNode;
    };
    if (
      childProps.side === "left" ||
      childProps.side === "right" ||
      childProps.side === "top" ||
      childProps.side === "bottom"
    ) {
      detected = childProps.side;
      return;
    }
    if (childProps.children) {
      detected = extractChildSide(childProps.children);
    }
  });
  return detected;
}

function Sheet({
  side,
  children,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive>) {
  const resolvedSide = side ?? extractChildSide(children) ?? "right";
  return (
    <DrawerPrimitive side={resolvedSide} {...props}>
      {children}
    </DrawerPrimitive>
  );
}

function SheetTrigger(
  props: React.ComponentProps<typeof DrawerTriggerPrimitive>
) {
  return <DrawerTriggerPrimitive {...props} />;
}

function SheetClose(props: React.ComponentProps<typeof DrawerClosePrimitive>) {
  return <DrawerClosePrimitive {...props} />;
}

function SheetPortal({ children }: { children?: React.ReactNode }) {
  return <>{children}</>;
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DrawerBackdropPrimitive>) {
  return (
    <DrawerBackdropPrimitive
      className={cn(
        "fixed inset-0 z-50 bg-background/70 supports-backdrop-filter:backdrop-blur-[2px]",
        className
      )}
      {...props}
    />
  );
}

function SheetContent({
  className,
  children,
  side: _side,
  showCloseButton = true,
  ...props
}: Omit<React.ComponentProps<typeof DrawerContentPrimitive>, "children"> & {
  children?: React.ReactNode;
  side?: DrawerSide;
  showCloseButton?: boolean;
}) {
  const hasCustomWidth =
    typeof className === "string" &&
    /\b(w-|sm:w-|max-w-|sm:max-w-|md:max-w-|lg:max-w-)/.test(className);

  return (
    <>
      <SheetOverlay />
      <DrawerContentPrimitive
        data-side={_side}
        className={cn(
          "relative flex flex-col gap-4 border-border bg-popover p-0 text-sm text-popover-foreground shadow-lg outline-none",
          !hasCustomWidth &&
            "data-[side=left]:w-[min(88vw,22rem)] data-[side=right]:w-[min(92vw,30rem)]",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DrawerClosePrimitive
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="absolute top-3 right-3 z-10 text-muted-foreground hover:text-foreground"
              />
            }
          >
            <XIcon strokeWidth={1.75} />
            <span className="sr-only">Close</span>
          </DrawerClosePrimitive>
        )}
      </DrawerContentPrimitive>
    </>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(
        "flex shrink-0 flex-col gap-1 border-b border-border px-5 py-4 pr-11",
        className
      )}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn(
        "mt-auto flex shrink-0 flex-col-reverse gap-2 border-t border-border bg-muted/40 px-5 py-3.5 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    />
  );
}

function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof DrawerTitlePrimitive>) {
  return (
    <DrawerTitlePrimitive
      className={cn(
        "font-heading text-base leading-tight font-semibold tracking-tight text-foreground",
        className
      )}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof DrawerDescriptionPrimitive>) {
  return (
    <DrawerDescriptionPrimitive
      className={cn(
        "mt-0 text-xs leading-relaxed text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetOverlay,
  SheetPortal,
  SheetTitle,
  SheetTrigger,
  createDrawerController,
};
