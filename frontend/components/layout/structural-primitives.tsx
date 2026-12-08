"use client";

import * as React from "react";
import {
  Resizable as ResizablePrimitive,
  ResizableHandle as ResizableHandlePrimitive,
  ResizablePanel as ResizablePanelPrimitive,
} from "@ui-sdk/react/resizable";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

const METRIC_STRIP_COLS = {
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
  5: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5",
} as const;

interface MetricStripProps extends React.ComponentProps<"div"> {
  columns?: keyof typeof METRIC_STRIP_COLS;
}

export function MetricStrip({
  columns = 4,
  className,
  children,
  ...props
}: MetricStripProps) {
  return (
    <div
      data-slot="metric-strip"
      className={cn(
        "grid overflow-hidden rounded-lg border border-border bg-card divide-y divide-border sm:divide-y-0 sm:divide-x",
        METRIC_STRIP_COLS[columns],
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

interface MetricStripItemProps extends React.ComponentProps<"div"> {
  label: React.ReactNode;
  value: React.ReactNode;
  subtext?: React.ReactNode;
  icon?: React.ReactNode;
  valueClassName?: string;
}

export function MetricStripItem({
  label,
  value,
  subtext,
  icon,
  valueClassName,
  className,
  ...props
}: MetricStripItemProps) {
  return (
    <div
      data-slot="metric-strip-item"
      className={cn("flex min-w-0 flex-col gap-1 px-4 py-3.5", className)}
      {...props}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate font-medium">{label}</span>
        {icon ? (
          <span className="shrink-0 text-muted-foreground">{icon}</span>
        ) : null}
      </div>
      <div
        className={cn(
          "truncate text-xl font-semibold tracking-tight text-foreground tabular-nums",
          valueClassName
        )}
      >
        {value}
      </div>
      {subtext ? (
        <div className="truncate text-[11px] text-muted-foreground">
          {subtext}
        </div>
      ) : null}
    </div>
  );
}

interface MetricStripFilterItemProps
  extends Omit<React.ComponentProps<"button">, "value"> {
  label: React.ReactNode;
  value: React.ReactNode;
  subtext?: React.ReactNode;
  icon?: React.ReactNode;
  active?: boolean;
  tone?: "default" | "success" | "warning" | "destructive" | "info";
}

const FILTER_VALUE_TONES = {
  default: "text-foreground",
  success: "text-green",
  warning: "text-gold",
  destructive: "text-destructive",
  info: "text-blue-text",
} as const;

export function MetricStripFilterItem({
  label,
  value,
  subtext,
  icon,
  active = false,
  tone = "default",
  className,
  ...props
}: MetricStripFilterItemProps) {
  return (
    <button
      type="button"
      data-slot="metric-strip-filter-item"
      data-active={active || undefined}
      aria-pressed={active}
      className={cn(
        "relative flex min-w-0 cursor-pointer flex-col gap-1 px-4 py-3 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset",
        active && "bg-muted/50 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary",
        className
      )}
      {...props}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate font-medium">{label}</span>
        {icon ? (
          <span className="shrink-0 text-muted-foreground">{icon}</span>
        ) : null}
      </div>
      <div
        className={cn(
          "truncate text-xl font-semibold tracking-tight tabular-nums",
          FILTER_VALUE_TONES[tone]
        )}
      >
        {value}
      </div>
      {subtext ? (
        <div className="truncate text-[11px] text-muted-foreground">
          {subtext}
        </div>
      ) : null}
    </button>
  );
}

export function SectionGroup({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="section-group"
      className={cn("divide-y divide-border", className)}
      {...props}
    />
  );
}

interface SectionRowProps
  extends Omit<React.ComponentProps<"section">, "title"> {
  title: React.ReactNode;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  meta?: React.ReactNode;
  contentClassName?: string;
}

export function SectionRow({
  title,
  description,
  badge,
  meta,
  children,
  className,
  contentClassName,
  ...props
}: SectionRowProps) {
  return (
    <section
      data-slot="section-row"
      className={cn(
        "grid grid-cols-1 gap-5 py-6 first:pt-1 last:pb-2 lg:grid-cols-12 lg:gap-8",
        className
      )}
      {...props}
    >
      <div className="min-w-0 space-y-1.5 lg:col-span-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">
            {title}
          </h2>
          {badge}
        </div>
        {description ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
        {meta ? <div className="pt-1">{meta}</div> : null}
      </div>
      <div
        className={cn(
          "min-w-0 space-y-4 lg:col-span-8",
          contentClassName
        )}
      >
        {children}
      </div>
    </section>
  );
}

export function PropertyList({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="property-list"
      className={cn(
        "divide-y divide-border overflow-hidden rounded-lg border border-border bg-card",
        className
      )}
      {...props}
    />
  );
}

interface PropertyRowProps extends React.ComponentProps<"div"> {
  label: React.ReactNode;
  description?: React.ReactNode;
  control?: React.ReactNode;
}

export function PropertyRow({
  label,
  description,
  control,
  children,
  className,
  ...props
}: PropertyRowProps) {
  return (
    <div
      data-slot="property-row"
      className={cn(
        "flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4",
        className
      )}
      {...props}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-[13px] font-medium text-foreground">{label}</div>
        {description ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {control || children ? (
        <div className="flex shrink-0 items-center gap-2">
          {control ?? children}
        </div>
      ) : null}
    </div>
  );
}

export function FilterToolbar({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="filter-toolbar"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2.5",
        className
      )}
      {...props}
    />
  );
}

interface DataTableShellProps extends React.ComponentProps<"div"> {
  header?: React.ReactNode;
  footer?: React.ReactNode;
  empty?: boolean;
  emptyState?: React.ReactNode;
  loading?: boolean;
  loadingState?: React.ReactNode;
  bodyClassName?: string;
}

export function DataTableShell({
  header,
  footer,
  empty = false,
  emptyState,
  loading = false,
  loadingState,
  children,
  className,
  bodyClassName,
  ...props
}: DataTableShellProps) {
  return (
    <div
      data-slot="data-table-shell"
      className={cn(
        "overflow-hidden rounded-lg border border-border bg-card",
        className
      )}
      {...props}
    >
      {header ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-2.5">
          {header}
        </div>
      ) : null}

      {loading && loadingState ? (
        <div className="p-6">{loadingState}</div>
      ) : empty && emptyState ? (
        <div className="px-6 py-12 text-center">{emptyState}</div>
      ) : (
        <div className={cn("overflow-x-auto", bodyClassName)}>{children}</div>
      )}

      {footer ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground">
          {footer}
        </div>
      ) : null}
    </div>
  );
}

interface SplitPaneProps extends React.ComponentProps<"div"> {
  primary: React.ReactNode;
  secondary?: React.ReactNode;
  secondaryPosition?: "left" | "right";
  secondaryClassName?: string;
  primaryClassName?: string;
}

export function SplitPane({
  primary,
  secondary,
  secondaryPosition = "right",
  secondaryClassName,
  primaryClassName,
  className,
  ...props
}: SplitPaneProps) {
  return (
    <div
      data-slot="split-pane"
      className={cn("flex min-h-0 flex-1 overflow-hidden", className)}
      {...props}
    >
      {secondary && secondaryPosition === "left" ? (
        <aside
          className={cn(
            "flex min-h-0 shrink-0 flex-col border-r border-border bg-background",
            secondaryClassName
          )}
        >
          {secondary}
        </aside>
      ) : null}

      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
          primaryClassName
        )}
      >
        {primary}
      </div>

      {secondary && secondaryPosition === "right" ? (
        <aside
          className={cn(
            "flex min-h-0 shrink-0 flex-col border-l border-border bg-background",
            secondaryClassName
          )}
        >
          {secondary}
        </aside>
      ) : null}
    </div>
  );
}

interface ResizableSplitPaneProps
  extends Omit<React.ComponentProps<typeof ResizablePrimitive>, "children"> {
  left: React.ReactNode;
  right: React.ReactNode;
  leftMinSize?: number;
  rightMinSize?: number;
  leftClassName?: string;
  rightClassName?: string;
}

export function ResizableSplitPane({
  left,
  right,
  leftMinSize = 20,
  rightMinSize = 25,
  leftClassName,
  rightClassName,
  className,
  ...props
}: ResizableSplitPaneProps) {
  return (
    <ResizablePrimitive
      className={cn(
        "flex min-h-0 flex-1 border-0 rounded-none",
        className
      )}
      {...props}
    >
      <ResizablePanelPrimitive
        minSize={leftMinSize}
        className={cn("flex min-h-0 flex-col p-0", leftClassName)}
      >
        {left}
      </ResizablePanelPrimitive>
      <ResizableHandlePrimitive
        aria-label="Resize panels"
        className="w-px bg-border hover:bg-primary/60 data-dragging:bg-primary"
      />
      <ResizablePanelPrimitive
        minSize={rightMinSize}
        className={cn("flex min-h-0 flex-col p-0", rightClassName)}
      >
        {right}
      </ResizablePanelPrimitive>
    </ResizablePrimitive>
  );
}

interface InspectorDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  headerBadge?: React.ReactNode;
  footer?: React.ReactNode;
  side?: "left" | "right";
  contentClassName?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}

export function InspectorDrawer({
  open,
  onOpenChange,
  title,
  description,
  headerBadge,
  footer,
  side = "right",
  contentClassName,
  bodyClassName,
  children,
}: InspectorDrawerProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} side={side}>
      <SheetContent
        side={side}
        className={cn(
          "flex h-full w-[min(94vw,38rem)] max-w-2xl flex-col gap-0 overflow-hidden bg-popover p-0",
          contentClassName
        )}
      >
        <SheetHeader className="gap-1 border-b border-border bg-background/60 px-5 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle className="text-sm font-semibold text-foreground">
              {title}
            </SheetTitle>
            {headerBadge}
          </div>
          {description ? (
            <SheetDescription className="text-xs text-muted-foreground">
              {description}
            </SheetDescription>
          ) : null}
        </SheetHeader>
        <div
          className={cn(
            "min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4",
            bodyClassName
          )}
        >
          {children}
        </div>
        {footer ? <SheetFooter>{footer}</SheetFooter> : null}
      </SheetContent>
    </Sheet>
  );
}
