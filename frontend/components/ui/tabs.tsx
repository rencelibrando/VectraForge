"use client";

import * as React from "react";
import {
  Tabs as TabsPrimitive,
  TabsIndicator as TabsIndicatorPrimitive,
  TabsList as TabsListPrimitive,
  TabsPanel as TabsPanelPrimitive,
  TabsTab as TabsTabPrimitive,
} from "@ui-sdk/react/tabs";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

type BaseTabsProps = Omit<
  React.ComponentProps<typeof TabsPrimitive>,
  "onValueChange"
> & {
  onValueChange?: (value: string) => void;
};

function Tabs({
  className,
  orientation = "horizontal",
  onValueChange,
  ...props
}: BaseTabsProps) {
  return (
    <TabsPrimitive
      orientation={orientation}
      onValueChange={
        onValueChange
          ? (next) => {
              if (next !== null) {
                onValueChange(next);
              }
            }
          : undefined
      }
      className={cn(
        "group/tabs flex flex-col gap-4 data-[orientation=vertical]:flex-row",
        className
      )}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex max-w-full items-center justify-start overflow-x-auto flex-nowrap text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden data-[orientation=vertical]:h-fit data-[orientation=vertical]:flex-col data-[orientation=vertical]:overflow-visible",
  {
    variants: {
      variant: {
        line: "w-full gap-1 rounded-none border-b border-border bg-transparent p-0",
        default: "w-full gap-1 rounded-none border-b border-border bg-transparent p-0",
        pill: "w-fit gap-0.5 rounded-md border border-border bg-muted/60 p-0.5 border-b",
      },
    },
    defaultVariants: {
      variant: "line",
    },
  }
);

function TabsList({
  className,
  variant = "line",
  ...props
}: React.ComponentProps<typeof TabsListPrimitive> &
  VariantProps<typeof tabsListVariants>) {
  return (
    <TabsListPrimitive
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  );
}

function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsTabPrimitive>) {
  return (
    <TabsTabPrimitive
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap text-[13px] font-medium text-muted-foreground transition-colors outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        "h-9 -mb-px rounded-none border-0 border-b-2 border-transparent bg-transparent px-3 data-selected:border-foreground data-selected:text-foreground",
        "group-data-[variant=pill]/tabs-list:mb-0 group-data-[variant=pill]/tabs-list:h-7 group-data-[variant=pill]/tabs-list:rounded-[5px] group-data-[variant=pill]/tabs-list:border-0 group-data-[variant=pill]/tabs-list:px-2.5 group-data-[variant=pill]/tabs-list:text-xs group-data-[variant=pill]/tabs-list:data-selected:bg-card group-data-[variant=pill]/tabs-list:data-selected:text-foreground",
        className
      )}
      {...props}
    />
  );
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPanelPrimitive>) {
  return (
    <TabsPanelPrimitive
      className={cn("pt-0 text-sm outline-none", className)}
      {...props}
    />
  );
}

const TabsTab = TabsTrigger;
const TabsPanel = TabsContent;
const TabsIndicator = TabsIndicatorPrimitive;

export {
  Tabs,
  TabsContent,
  TabsIndicator,
  TabsList,
  TabsPanel,
  TabsTab,
  TabsTrigger,
  tabsListVariants,
};
