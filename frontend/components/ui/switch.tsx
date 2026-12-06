"use client";

import * as React from "react";
import {
  Switch as SwitchPrimitive,
  SwitchThumb as SwitchThumbPrimitive,
} from "@ui-sdk/react/switch";
import { cn } from "@/lib/utils";

type SwitchProps = React.ComponentProps<typeof SwitchPrimitive> & {
  size?: "sm" | "default";
};

function Switch({ className, size = "default", ...props }: SwitchProps) {
  return (
    <SwitchPrimitive
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 cursor-pointer items-center rounded-full border border-border bg-muted p-0.5 transition-[background-color,border-color,box-shadow,opacity] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 aria-invalid:border-destructive data-[size=default]:h-5 data-[size=default]:w-9 data-[size=sm]:h-4 data-[size=sm]:w-7 data-checked:border-primary data-checked:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchThumbPrimitive
        className={cn(
          "pointer-events-none block rounded-full bg-background shadow-none ring-0 transition-[margin,background-color] group-data-[size=default]/switch:size-3.5 group-data-[size=sm]/switch:size-2.5 data-checked:ml-auto data-checked:bg-primary-foreground data-unchecked:bg-muted-foreground/80 dark:data-unchecked:bg-foreground/80"
        )}
      />
    </SwitchPrimitive>
  );
}

export { Switch };
