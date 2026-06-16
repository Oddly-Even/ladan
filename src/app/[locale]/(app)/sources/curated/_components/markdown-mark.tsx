/**
 * The Markdown mark (CommonMark's rounded-rect "M↓"), drawn with `currentColor`
 * so it themes. The curated feature is OKF = markdown, so this is its brand
 * glyph — used in the catalog eyebrow + card badges, the create dialog, and the
 * editor sidebar. A custom inline SVG because lucide-react ships no markdown
 * icon and the mark is the feature's identity, not a generic file glyph.
 */
export function MarkdownMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 208 128"
      fill="none"
      aria-hidden
      className={className}
      preserveAspectRatio="xMidYMid meet"
    >
      <rect
        x="5"
        y="5"
        width="198"
        height="118"
        rx="16"
        ry="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="10"
      />
      <path
        fill="currentColor"
        d="M30 98V30h20l20 25 20-25h20v68H90V59L70 84 50 59v39H30zm125 0-30-33h20V30h20v35h20l-30 33z"
      />
    </svg>
  );
}
