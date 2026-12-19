import type { SVGProps } from "react";

type GlyphProps = SVGProps<SVGSVGElement>;

/**
 * Custom Leakmeter utility meter mark:
 * Semicircular dial + calibration ticks + angled needle in 1.5px ink stroke,
 * with a single falling signal-red droplet at the needle tip representing cache leak.
 */
export function MeterMark({ className = "h-8 w-8", ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <rect
        x="1.5"
        y="1.5"
        width="29"
        height="29"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M 6.5 21.5 A 9.5 9.5 0 0 1 25.5 21.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <line
        x1="5"
        y1="21.5"
        x2="27"
        y2="21.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <line
        x1="7.5"
        y1="18.2"
        x2="9.3"
        y2="18.9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <line
        x1="10.8"
        y1="13.6"
        x2="12.1"
        y2="15"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <line
        x1="16"
        y1="12"
        x2="16"
        y2="13.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <line
        x1="21.2"
        y1="13.6"
        x2="19.9"
        y2="15"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <line
        x1="24.5"
        y1="18.2"
        x2="22.7"
        y2="18.9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <line
        x1="16"
        y1="21.5"
        x2="22.3"
        y2="13.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <circle
        cx="16"
        cy="21.5"
        r="1.4"
        fill="var(--paper)"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M 23.4 15.1 C 23.4 15.1 25.4 17.7 25.4 19 A 2 2 0 0 1 21.4 19 C 21.4 17.7 23.4 15.1 23.4 15.1 Z"
        fill="var(--leak)"
        stroke="var(--leak)"
        strokeWidth="1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 1.5px geometric warning triangle replacing raw emoji in statusline readout. */
export function WarningTriGlyph({ className = "h-4 w-4", ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <path
        d="M 8 2.2 L 14.2 13.5 H 1.8 Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="miter"
      />
      <line
        x1="8"
        y1="6.3"
        x2="8"
        y2="9.7"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <rect x="7.25" y="11" width="1.5" height="1.5" fill="currentColor" />
    </svg>
  );
}

/** 1.5px uniform-stroke blueprint copy symbol. */
export function CopyGlyph({ className = "h-3.5 w-3.5", ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <rect
        x="5.25"
        y="5.25"
        width="8.5"
        height="8.5"
        rx="0.5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M 10.75 5.25 V 2.25 H 2.25 V 10.75 H 5.25"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
    </svg>
  );
}

/** 1.5px uniform-stroke verification check symbol. */
export function CheckGlyph({ className = "h-3.5 w-3.5", ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <path
        d="M 3 8.5 L 6.5 12 L 13.2 4.3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

/** 1.5px uniform-stroke arrow right. */
export function ArrowRightGlyph({ className = "h-3.5 w-3.5", ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <line
        x1="2.5"
        y1="8"
        x2="13"
        y2="8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <path
        d="M 9.2 4 L 13.2 8 L 9.2 12"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

/** 1.5px uniform-stroke arrow left. */
export function ArrowLeftGlyph({ className = "h-3.5 w-3.5", ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <line
        x1="13.5"
        y1="8"
        x2="3"
        y2="8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <path
        d="M 6.8 4 L 2.8 8 L 6.8 12"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

/** 1.5px uniform-stroke download glyph. */
export function DownloadGlyph({ className = "h-3.5 w-3.5", ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <line
        x1="8"
        y1="2.5"
        x2="8"
        y2="10.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <path
        d="M 4.5 7.5 L 8 11 L 11.5 7.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <path
        d="M 2.5 11.5 V 13.75 H 13.5 V 11.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
    </svg>
  );
}

/** 1.5px uniform-stroke directional chevron. */
export function ChevronGlyph({
  open = false,
  className = "h-3.5 w-3.5",
  ...rest
}: GlyphProps & { open?: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <path
        d={open ? "M 4 10 L 8 6 L 12 10" : "M 4 6 L 8 10 L 12 6"}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
    </svg>
  );
}

/** 1.5px half-filled polarity dial for paper/ink theme switching. */
export function ThemeDialGlyph({ className = "h-4 w-4", ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <circle
        cx="8"
        cy="8"
        r="5.75"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path d="M 8 2.25 A 5.75 5.75 0 0 0 8 13.75 Z" fill="currentColor" />
    </svg>
  );
}
