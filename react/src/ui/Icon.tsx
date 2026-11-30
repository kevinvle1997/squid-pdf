import type { ReactNode } from "react";

/** Drawn at its own size, a unit of its viewBox to a pixel, so every icon's stroke is the same weight. */
export function Icon({
  width,
  height = width,
  className,
  children,
}: {
  width: number;
  height?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {children}
    </svg>
  );
}
