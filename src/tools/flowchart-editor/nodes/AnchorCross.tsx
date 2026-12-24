/**
 * Hover anchor marker for the 8 edge connection points.
 *
 * Uses a thin × inside a comfortable transparent hit area instead of a heavy filled dot,
 * so anchors stay discoverable without overpowering the shape itself.
 */
export function AnchorCross() {
  return (
    <span
      data-testid="flowchart-anchor-cross"
      className="absolute left-1/2 top-1/2 flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 cursor-crosshair items-center justify-center text-blue-400/85 opacity-0 transition group-hover/node:opacity-100 hover:text-blue-500"
    >
      <svg
        viewBox="0 0 16 16"
        className="pointer-events-none h-3 w-3 overflow-visible"
        aria-hidden="true"
      >
        <path
          d="M3.25 3.25 L12.75 12.75 M12.75 3.25 L3.25 12.75"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.25}
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}
