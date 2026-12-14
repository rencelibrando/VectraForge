import * as React from "react";
import { cn } from "@/lib/utils";

export interface LandingSectionProps {
  id?: string;
  ariaLabelledBy?: string;
  tone?: "default" | "sunken";
  className?: string;
  containerClassName?: string;
  children: React.ReactNode;
}

export function LandingSection({
  id,
  ariaLabelledBy,
  tone = "default",
  className,
  containerClassName,
  children,
}: LandingSectionProps) {
  return (
    <section
      id={id}
      aria-labelledby={ariaLabelledBy}
      className={cn(
        "scroll-mt-20 border-b border-border py-14 sm:py-20",
        tone === "sunken" ? "bg-muted/35 dark:bg-surface-sunken" : "bg-background",
        className
      )}
    >
      <div
        className={cn(
          "mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8",
          containerClassName
        )}
      >
        {children}
      </div>
    </section>
  );
}

export interface LandingSectionHeaderProps {
  eyebrow: string;
  title: string;
  titleId: string;
  description: string;
  className?: string;
  children?: React.ReactNode;
}

export function LandingSectionHeader({
  eyebrow,
  title,
  titleId,
  description,
  className,
  children,
}: LandingSectionHeaderProps) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between",
        className
      )}
    >
      <div className="max-w-2xl space-y-2">
        <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {eyebrow}
        </p>
        <h2
          id={titleId}
          className="font-heading text-xl font-semibold tracking-tight text-foreground text-balance sm:text-2xl"
        >
          {title}
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
          {description}
        </p>
      </div>
      {children ? <div className="shrink-0">{children}</div> : null}
    </div>
  );
}
