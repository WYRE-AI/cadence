import type { SVGProps } from "react";

/** Minimal local icon set — clean line glyphs (24px grid, currentColor stroke).
 *  Local + dependency-free so they resolve cleanly under NodeNext and match the
 *  product aesthetic. Add new glyphs here as the UI needs them. */

export interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

function svg(path: React.ReactNode) {
  return function IconCmp({ size = 18, ...rest }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        {...rest}
      >
        {path}
      </svg>
    );
  };
}

export const CalendarIcon = svg(
  <>
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <path d="M16 2v4M8 2v4M3 10h18" />
  </>,
);

export const ClockIcon = svg(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </>,
);

export const ChartIcon = svg(
  <>
    <path d="M4 20V4" />
    <rect x="7" y="11" width="3" height="9" />
    <rect x="13" y="7" width="3" height="13" />
    <rect x="19" y="14" width="0.01" height="6" />
    <path d="M4 20h17" />
  </>,
);

export const RouteIcon = svg(
  <>
    <circle cx="6" cy="19" r="2" />
    <circle cx="18" cy="5" r="2" />
    <path d="M6 17V9a4 4 0 0 1 4-4h6M18 7v8a4 4 0 0 1-4 4H8" />
  </>,
);

export const TrendIcon = svg(
  <>
    <path d="M3 17l6-6 4 4 7-7" />
    <path d="M14 8h6v6" />
  </>,
);

export const SignOutIcon = svg(
  <>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <path d="M16 17l5-5-5-5M21 12H9" />
  </>,
);

export const PlusIcon = svg(<path d="M12 5v14M5 12h14" />);

export const EditIcon = svg(
  <>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </>,
);

export const LinkIcon = svg(
  <>
    <path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1" />
    <path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1" />
  </>,
);

export const TrashIcon = svg(
  <>
    <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
  </>,
);

export const CheckIcon = svg(<path d="M20 6 9 17l-5-5" />);

export const CopyIcon = svg(
  <>
    <rect x="9" y="9" width="13" height="13" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </>,
);

export const PaletteIcon = svg(
  <>
    <path d="M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12" />
    <circle cx="7.5" cy="10.5" r="1" fill="currentColor" stroke="none" />
    <circle cx="10.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
    <circle cx="14.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
    <circle cx="16.5" cy="11" r="1" fill="currentColor" stroke="none" />
  </>,
);
