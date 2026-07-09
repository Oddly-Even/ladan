/**
 * Real platform logomarks for the chat integrations Ladan provisions to,
 * rendered inline like lucide icons (sized via `className`). Same convention
 * as `McpIcon`: `strokeWidth` is accepted (to satisfy the lucide prop shape)
 * but ignored — the brands' stroke weights are intrinsic to the marks.
 *
 * Marks mirror the ladan-web site. Eneo: the brand mark (text stripped),
 * keeping its official #1a7ad4 — a vendor logo's color is intrinsic, so the
 * tokens-only rule doesn't apply. Open WebUI: the "OI" mark as a true vector
 * on `currentColor`, so it themes in light + dark.
 */
type VendorIconProps = {
  className?: string;
  strokeWidth?: number;
  /** Accepted for lucide-compatible call sites; the marks are always aria-hidden. */
  "aria-hidden"?: boolean;
};

export function EneoIcon({ className, strokeWidth: _strokeWidth }: VendorIconProps) {
  return (
    <svg viewBox="-2 -2 210 176" fill="#1a7ad4" className={className} aria-hidden>
      <path d="M 107.5,-0.5 C 114.833,-0.5 122.167,-0.5 129.5,-0.5C 176.816,9.15707 202.149,38.1571 205.5,86.5C 203.389,125.423 184.389,152.257 148.5,167C 142.419,168.71 136.419,170.21 130.5,171.5C 123.5,171.5 116.5,171.5 109.5,171.5C 93.3852,168.947 78.7185,162.781 65.5,153C 57.3188,144.986 49.3188,136.819 41.5,128.5C 61.6527,107.847 81.9861,87.3471 102.5,67C 111.582,60.8816 121.249,59.8816 131.5,64C 144.46,73.9171 146.96,86.0837 139,100.5C 131.833,107.667 124.667,114.833 117.5,122C 138.893,122.044 151.726,111.544 156,90.5C 156.442,68.8872 146.275,55.0539 125.5,49C 112.803,46.9218 101.803,50.2552 92.5,59C 86.6667,64.8333 80.8333,70.6667 75,76.5C 63.5,65 52,53.5 40.5,42C 50.2305,31.5999 60.5639,21.9333 71.5,13C 82.7423,6.20074 94.7423,1.70074 107.5,-0.5 Z" />
      <path d="M -0.5,87.5 C -0.5,85.8333 -0.5,84.1667 -0.5,82.5C 10.1734,71.9931 21.0067,61.6598 32,51.5C 43.9725,62.3055 55.4725,73.6388 66.5,85.5C 55.5,97.1667 44.1667,108.5 32.5,119.5C 21.4793,108.812 10.4793,98.1453 -0.5,87.5 Z" />
    </svg>
  );
}

export function OpenWebUiIcon({ className, strokeWidth: _strokeWidth }: VendorIconProps) {
  return (
    <svg viewBox="0 0 24 19" fill="none" className={className} aria-hidden>
      <circle cx="8.5" cy="9.5" r="6" stroke="currentColor" strokeWidth="4" />
      <rect x="19.5" y="1.5" width="4" height="16" rx="1.2" fill="currentColor" />
    </svg>
  );
}
