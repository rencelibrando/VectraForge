import * as React from "react";

export interface BrandIconProps extends React.SVGProps<SVGSVGElement> {
  size?: number | string;
  strokeWidth?: number | string;
}

/**
 * VectraForge Brand Insignia
 * Geometric hexagonal vector-forge mark symbolizing multi-tenant embeddings & retrieval pipelines.
 */
export function VectraForgeLogo({
  size = 24,
  strokeWidth = 1.75,
  className,
  ...props
}: BrandIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...props}
    >
      {/* Outer Hexagonal Forge Container */}
      <polygon points="12 2 20.5 7 20.5 17 12 22 3.5 17 3.5 7 12 2" />
      {/* Inner Vector Chevron ("V") */}
      <polyline points="7.5 8.5 12 16 16.5 8.5" />
      {/* Central Vector Node */}
      <circle cx="12" cy="8.5" r="1.5" fill="currentColor" stroke="none" />
      <line x1="12" y1="16" x2="12" y2="21.5" />
    </svg>
  );
}
