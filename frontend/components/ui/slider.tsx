"use client";

import * as React from "react";
import {
  Slider as SliderPrimitive,
  SliderControl as SliderControlPrimitive,
  SliderIndicator as SliderIndicatorPrimitive,
  SliderThumb as SliderThumbPrimitive,
  SliderTrack as SliderTrackPrimitive,
  SliderValue as SliderValuePrimitive,
} from "@ui-sdk/react/slider";
import { cn } from "@/lib/utils";

function Slider<Value extends number | number[] = number>({
  className,
  ...props
}: React.ComponentProps<typeof SliderPrimitive<Value>>) {
  return (
    <SliderPrimitive<Value>
      className={cn("flex w-full min-w-0 flex-col gap-1.5", className)}
      {...props}
    />
  );
}

function SliderControl({
  className,
  ...props
}: React.ComponentProps<typeof SliderControlPrimitive>) {
  return (
    <SliderControlPrimitive
      className={cn("flex h-5 w-full cursor-pointer items-center touch-none", className)}
      {...props}
    />
  );
}

function SliderTrack({
  className,
  ...props
}: React.ComponentProps<typeof SliderTrackPrimitive>) {
  return (
    <SliderTrackPrimitive
      className={cn("relative h-1.5 w-full rounded-full bg-muted", className)}
      {...props}
    />
  );
}

function SliderIndicator({
  className,
  ...props
}: React.ComponentProps<typeof SliderIndicatorPrimitive>) {
  return (
    <SliderIndicatorPrimitive
      className={cn("rounded-full bg-primary", className)}
      {...props}
    />
  );
}

function SliderThumb({
  className,
  ...props
}: React.ComponentProps<typeof SliderThumbPrimitive>) {
  return (
    <SliderThumbPrimitive
      className={cn(
        "size-4 rounded-full border border-primary bg-background shadow-none transition-transform focus-within:ring-2 focus-within:ring-ring/40 data-disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
}

const SliderValue = SliderValuePrimitive;

interface SliderFieldProps {
  id?: string;
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  className?: string;
}

function SliderField({
  id,
  value,
  onValueChange,
  min = 0,
  max = 1,
  step = 0.05,
  disabled = false,
  ariaLabel,
  ariaLabelledBy,
  className,
}: SliderFieldProps) {
  return (
    <Slider<number>
      id={id}
      value={value}
      onValueChange={(next) => {
        if (typeof next === "number") {
          onValueChange(next);
        }
      }}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      className={className}
    >
      <SliderControl>
        <SliderTrack>
          <SliderIndicator />
          <SliderThumb
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
          />
        </SliderTrack>
      </SliderControl>
    </Slider>
  );
}

export {
  Slider,
  SliderControl,
  SliderField,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
  SliderValue,
};
