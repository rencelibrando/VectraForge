"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface ChartCardProps {
  title: string;
  description: string;
  icon: ReactNode;
  headerRight?: ReactNode;
  ariaLabel: string;
  className?: string;
  contentClassName?: string;
  children: ReactNode;
}

export function ChartCard({
  title,
  description,
  icon,
  headerRight,
  ariaLabel,
  className,
  contentClassName,
  children,
}: ChartCardProps) {
  return (
    <section
      role="figure"
      aria-label={ariaLabel}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card",
        className
      )}
    >
      <div className="flex items-start justify-between gap-2.5 border-b border-border bg-muted/20 px-4 py-3">
        <div className="flex min-w-0 items-start gap-2">
          <div
            className="mt-0.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          >
            {icon}
          </div>
          <div className="min-w-0 space-y-0.5">
            <h3 className="text-[13px] leading-snug font-semibold text-foreground">
              {title}
            </h3>
            <p className="text-[11px] leading-snug text-muted-foreground">
              {description}
            </p>
          </div>
        </div>
        {headerRight ? <div className="shrink-0">{headerRight}</div> : null}
      </div>
      <div
        className={cn("flex min-w-0 flex-1 flex-col p-4", contentClassName)}
      >
        {children}
      </div>
    </section>
  );
}

interface ChartEmptyStateProps {
  icon: ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  compact?: boolean;
}

export function ChartEmptyState({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  compact = false,
}: ChartEmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-1 flex-col items-center justify-center px-4 text-center",
        compact ? "min-h-[120px] py-5" : "min-h-[210px] py-8"
      )}
    >
      <div className="mb-2 text-muted-foreground/50" aria-hidden="true">
        {icon}
      </div>
      <p className="text-xs font-medium text-foreground">{title}</p>
      <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-muted-foreground">
        {description}
      </p>
      {actionLabel && onAction ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={onAction}
          className="mt-3"
        >
          {actionLabel}
        </Button>
      ) : null}
    </div>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedSwitchProps<T extends string> {
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
}

export function SegmentedSwitch<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
}: SegmentedSwitchProps<T>) {
  return (
    <SegmentedControlField<T>
      value={value}
      onValueChange={onChange}
      options={options}
      ariaLabel={ariaLabel}
      size="sm"
      disabled={disabled}
    />
  );
}

interface TooltipRow {
  label: string;
  value: string | number;
  color?: string;
}

interface AnalyticsTooltipBoxProps {
  title?: string;
  subtitle?: string;
  rows: TooltipRow[];
  hint?: string;
}

export function AnalyticsTooltipBox({
  title,
  subtitle,
  rows,
  hint,
}: AnalyticsTooltipBoxProps) {
  return (
    <div className="max-w-[260px] rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      {title ? (
        <p className="leading-snug font-semibold text-foreground">{title}</p>
      ) : null}
      {subtitle ? (
        <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted-foreground">
          {subtitle}
        </p>
      ) : null}
      <div className="mt-1.5 space-y-1">
        {rows.map((row, idx) => (
          <div
            key={`${row.label}-${idx}`}
            className="flex items-center justify-between gap-3"
          >
            <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              {row.color ? (
                <span
                  className="inline-block size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: row.color }}
                  aria-hidden="true"
                />
              ) : null}
              <span className="truncate">{row.label}</span>
            </span>
            <span className="shrink-0 font-semibold text-foreground tabular-nums">
              {row.value}
            </span>
          </div>
        ))}
      </div>
      {hint ? (
        <p className="mt-1.5 border-t border-border pt-1 text-[10px] text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function AnalyticsSkeleton() {
  return (
    <div
      className="space-y-4"
      aria-busy="true"
      aria-label="Loading analytics visualizations"
    >
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="space-y-3 rounded-lg border border-border bg-card p-4 xl:col-span-7">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-[220px] w-full" />
        </div>
        <div className="space-y-3 rounded-lg border border-border bg-card p-4 xl:col-span-5">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-[220px] w-full" />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="space-y-3 rounded-lg border border-border bg-card p-4 xl:col-span-6">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-[220px] w-full" />
        </div>
        <div className="space-y-3 rounded-lg border border-border bg-card p-4 xl:col-span-6">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-[220px] w-full" />
        </div>
      </div>
    </div>
  );
}
