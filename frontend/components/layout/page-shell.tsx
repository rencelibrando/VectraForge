"use client";

import React from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Info,
  Lock,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

export {
  DataTableShell,
  FilterToolbar,
  InspectorDrawer,
  MetricStrip,
  MetricStripFilterItem,
  MetricStripItem,
  PropertyList,
  PropertyRow,
  ResizableSplitPane,
  SectionGroup,
  SectionRow,
  SplitPane,
} from "@/components/layout/structural-primitives";

const WIDTH_CLASSES = {
  narrow: "mx-auto max-w-5xl",
  standard: "mx-auto max-w-7xl",
  wide: "w-full max-w-none",
  full: "w-full max-w-none",
} as const;

interface PageShellProps {
  children: React.ReactNode;
  width?: keyof typeof WIDTH_CLASSES;
  scroll?: "page" | "locked";
  className?: string;
  contentClassName?: string;
}

export function PageShell({
  children,
  width = "full",
  scroll = "page",
  className,
  contentClassName,
}: PageShellProps) {
  if (scroll === "locked") {
    return (
      <div
        className={cn(
          "flex min-h-0 w-full flex-1 flex-col overflow-hidden",
          className
        )}
      >
        <div
          className={cn(
            "flex min-h-0 w-full flex-1 flex-col overflow-hidden",
            WIDTH_CLASSES[width],
            contentClassName
          )}
        >
          {children}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "min-h-0 w-full flex-1 overflow-y-auto overscroll-contain",
        className
      )}
    >
      <div
        className={cn(
          "w-full space-y-6 px-4 py-5 pb-12 sm:px-6 lg:px-8",
          WIDTH_CLASSES[width],
          contentClassName
        )}
      >
        {children}
      </div>
    </div>
  );
}

interface PageHeaderProps {
  title: string;
  description?: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  backHref?: string;
  backLabel?: string;
  breadcrumb?: React.ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  description,
  badge,
  actions,
  backHref,
  backLabel = "Back",
  breadcrumb,
  className,
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        "flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-start sm:justify-between",
        className
      )}
    >
      <div className="min-w-0 space-y-1">
        {backHref ? (
          <Link
            href={backHref}
            className="mb-1 inline-flex items-center gap-1.5 rounded text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            {backLabel}
          </Link>
        ) : null}
        {breadcrumb}
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-heading text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            {title}
          </h1>
          {badge}
        </div>
        {description ? (
          <p className="max-w-3xl text-[13px] leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pt-0.5">
          {actions}
        </div>
      ) : null}
    </header>
  );
}

const BANNER_STYLES = {
  info: "border-blue-text/25 bg-blue-soft text-foreground [&_[data-banner-icon]]:text-blue-text",
  success:
    "border-green/25 bg-green-soft text-foreground [&_[data-banner-icon]]:text-green",
  warning:
    "border-gold/25 bg-gold-soft text-foreground [&_[data-banner-icon]]:text-gold",
  error:
    "border-destructive/25 bg-destructive-soft text-destructive [&_[data-banner-icon]]:text-destructive",
} as const;

const BANNER_ICONS = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: AlertCircle,
} as const;

interface StatusBannerProps {
  variant?: keyof typeof BANNER_STYLES;
  title?: string;
  children: React.ReactNode;
  action?: React.ReactNode;
  onDismiss?: () => void;
  className?: string;
}

export function StatusBanner({
  variant = "info",
  title,
  children,
  action,
  onDismiss,
  className,
}: StatusBannerProps) {
  const Icon = BANNER_ICONS[variant];
  const role =
    variant === "error" || variant === "warning" ? "alert" : "status";

  return (
    <div
      role={role}
      aria-live={role === "alert" ? "assertive" : "polite"}
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs sm:text-[13px]",
        BANNER_STYLES[variant],
        className
      )}
    >
      <Icon
        data-banner-icon=""
        className="mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 space-y-0.5">
        {title ? (
          <p className="font-semibold leading-snug">{title}</p>
        ) : null}
        <div className="leading-relaxed">{children}</div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

interface ReadOnlyNoticeProps {
  roleLabel?: string | null;
  scope?: string;
  className?: string;
}

export function ReadOnlyNotice({
  roleLabel,
  scope = "these settings",
  className,
}: ReadOnlyNoticeProps) {
  const roleText = roleLabel ? ` (${roleLabel} role)` : "";
  return (
    <div
      role="status"
      className={cn(
        "flex items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground",
        className
      )}
    >
      <Lock
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <span>
        Read-only view{roleText}. Only workspace administrators or owners can
        change {scope}.
      </span>
    </div>
  );
}
