"use client";

import * as React from "react";
import {
  Avatar as AvatarPrimitive,
  AvatarFallback as AvatarFallbackPrimitive,
  AvatarImage as AvatarImagePrimitive,
} from "@ui-sdk/react/avatar";
import { apiUrl } from "@/lib/config";
import { cn } from "@/lib/utils";

function Avatar({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof AvatarPrimitive> & {
  size?: "default" | "sm" | "lg";
}) {
  const hasCustomSize =
    typeof className === "string" &&
    (className.includes("size-") ||
      className.includes("w-") ||
      className.includes("h-"));

  return (
    <AvatarPrimitive
      data-size={size}
      className={cn(
        "group/avatar relative flex shrink-0 overflow-hidden rounded-full bg-muted select-none",
        !hasCustomSize && "size-8",
        !hasCustomSize && "data-[size=lg]:size-10 data-[size=sm]:size-6",
        className
      )}
      {...props}
    />
  );
}

export function normalizeAvatarSrc(
  rawSrc?: string | Blob | null | undefined
): string | undefined {
  if (!rawSrc) return undefined;
  if (typeof rawSrc !== "string") {
    if (
      typeof window !== "undefined" &&
      typeof Blob !== "undefined" &&
      rawSrc instanceof Blob
    ) {
      try {
        return URL.createObjectURL(rawSrc);
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
  const trimmed = rawSrc.trim();
  if (!trimmed || trimmed === "null" || trimmed === "undefined") {
    return undefined;
  }

  if (typeof window !== "undefined") {
    const match = trimmed.match(/\/avatars\/([^/?#]+)/);
    if (match && match[1]) {
      const qIndex = trimmed.indexOf("?");
      const query = qIndex !== -1 ? trimmed.slice(qIndex).split("#")[0] : "";
      return apiUrl(`/api/profiles/avatar/${match[1]}${query}`);
    }

    if (
      window.location.protocol === "https:" &&
      trimmed.startsWith("http://") &&
      !trimmed.includes("localhost") &&
      !trimmed.includes("127.0.0.1")
    ) {
      return trimmed.replace(/^http:\/\//i, "https://");
    }
  }

  return trimmed;
}

function AvatarImage({
  className,
  src,
  onError,
  ...props
}: React.ComponentProps<typeof AvatarImagePrimitive>) {
  const normalizedSrc = React.useMemo(() => normalizeAvatarSrc(src), [src]);
  const [fallbackOverride, setFallbackOverride] = React.useState<{
    source: string;
    fallback: string;
  } | null>(null);

  const currentSrc =
    fallbackOverride && fallbackOverride.source === normalizedSrc
      ? fallbackOverride.fallback
      : normalizedSrc;

  const handleError = React.useCallback(
    (event: React.SyntheticEvent<HTMLImageElement, Event>) => {
      onError?.(event);
      if (!normalizedSrc) return;
      if (fallbackOverride && fallbackOverride.source === normalizedSrc) return;
      const match = normalizedSrc.match(/\/avatars\/([^/?#]+)/);
      if (
        match &&
        match[1] &&
        !normalizedSrc.includes("/api/profiles/avatar/")
      ) {
        setFallbackOverride({
          source: normalizedSrc,
          fallback: apiUrl(`/api/profiles/avatar/${match[1]}`),
        });
      }
    },
    [fallbackOverride, normalizedSrc, onError]
  );

  return (
    <AvatarImagePrimitive
      src={currentSrc}
      onError={handleError}
      loading="eager"
      decoding="async"
      className={cn(
        "aspect-square size-full rounded-full object-cover",
        className
      )}
      {...props}
    />
  );
}

function AvatarFallback({
  className,
  ...props
}: React.ComponentProps<typeof AvatarFallbackPrimitive>) {
  return (
    <AvatarFallbackPrimitive
      className={cn(
        "flex size-full items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground select-none group-data-[size=sm]/avatar:text-[10px]",
        className
      )}
      {...props}
    />
  );
}

function AvatarBadge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="avatar-badge"
      className={cn(
        "absolute right-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background select-none",
        "group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden",
        "group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2",
        "group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2",
        className
      )}
      {...props}
    />
  );
}

function AvatarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group"
      className={cn(
        "group/avatar-group flex -space-x-2 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background",
        className
      )}
      {...props}
    />
  );
}

function AvatarGroupCount({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group-count"
      className={cn(
        "relative flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs text-muted-foreground ring-2 ring-background group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=sm]/avatar-group:size-6 [&>svg]:size-3.5",
        className
      )}
      {...props}
    />
  );
}

export {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
};
