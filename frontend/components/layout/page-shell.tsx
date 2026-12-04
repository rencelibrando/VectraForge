"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeft, AlertCircle, CheckCircle2, Info, Lock, AlertTriangle, X } from "lucide-react";
import { cn } from "cn";

const WIDTH_CLASSES = {
  narrow: "mx-auto max-w-5xl",
  standard: "w-full max-w-none",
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

/**
 * Standard outer layout container for dashboard routes. Dynamically fills
 * available workspace width with consistent gutter padding and scroll ownership.
 */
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
          "flex flex-1 min-h-0 w-full flex-col overflow-hidden",
          className
        )}
      >
        <div
          className={cn(
            "flex flex-1 min-h-0 w-full flex-col overflow-hidden",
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
        "flex-1 min-h-0 w-full overflow-y-auto overscroll-contain",
        className
      )}
    >
      <div
        className={cn(
          "w-full space-y-6 px-1 pt-1 pb-10 sm:px-2 sm:pt-2",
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

/**
 * Canonical top header for dashboard pages with optional back link, badge,
 * description, and right-aligned action controls.
 */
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
        "flex flex-col gap-3 border-b border-border/60 pb-4 sm:flex-row sm:items-start sm:justify-between",
        className
      )}
    >
      <div className="min-w-0 space-y-1.5">
        {backHref ? (
          <Link
            href={backHref}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            {backLabel}
          </Link>
        ) : null}
        {breadcrumb}
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            {title}
          </h1>
          {badge}
        </div>
        {description ? (
          <p className="max-w-4xl text-sm text-muted-foreground">{description}</p>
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
  info: "border-blue-text/30 bg-blue-soft text-foreground [&_[data-banner-icon]]:text-blue-text",
  success: "border-green/30 bg-green-soft text-foreground [&_[data-banner-icon]]:text-green",
  warning: "border-gold/30 bg-gold-soft text-foreground [&_[data-banner-icon]]:text-gold",
  error: "border-destructive/30 bg-destructive-soft text-destructive [&_[data-banner-icon]]:text-destructive",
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

/**
 * Semantic inline feedback banner built from Theme-Lock-safe tokens.
 */
export function StatusBanner({
  variant = "info",
  title,
  children,
  action,
  onDismiss,
  className,
}: StatusBannerProps) {
  const Icon = BANNER_ICONS[variant];
  const role = variant === "error" || variant === "warning" ? "alert" : "status";

  return (
    <div
      role={role}
      aria-live={role === "alert" ? "assertive" : "polite"}
      className={cn(
        "flex items-start gap-3 rounded-xl border px-4 py-3 text-sm",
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
        {title ? <p className="font-semibold leading-snug">{title}</p> : null}
        <div className="text-sm leading-relaxed">{children}</div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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

/**
 * Standard read-only banner shown at the top of pages or tabs when the user's
 * role cannot mutate settings.
 */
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
        "flex items-center gap-3 rounded-xl border border-border/70 bg-muted/40 px-4 py-2.5 text-sm text-muted-foreground",
        className
      )}
    >
      <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span>
        Read-only view{roleText}. Only workspace administrators or owners can change {scope}.
      </span>
    </div>
  );
}
