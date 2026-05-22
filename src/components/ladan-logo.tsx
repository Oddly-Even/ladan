import { cn } from "@/lib/utils";

type LadanLogoProps = {
  size?: number;
  className?: string;
  title?: string;
};

export function LadanLogo({ size = 20, className, title = "Ladan" }: LadanLogoProps) {
  // Unique mask id so multiple instances on one page don't collide.
  const maskId = `ladan-mark-doors-${size}`;
  return (
    <svg
      width={size}
      height={size * 1.05}
      viewBox="0 0 100 105"
      role="img"
      aria-label={title}
      className={cn("inline-block shrink-0", className)}
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="105">
          <rect width="100" height="105" fill="white" />
          {/* Clean double-door cutout. Center seam preserved as a 1.6-wide white strip. */}
          <rect x="28" y="56" width="44" height="44" fill="black" />
          <rect x="49.2" y="56" width="1.6" height="44" fill="white" />
        </mask>
      </defs>
      <path d="M50 4 L96 38 L96 101 L4 101 L4 38 Z" fill="currentColor" mask={`url(#${maskId})`} />
    </svg>
  );
}
