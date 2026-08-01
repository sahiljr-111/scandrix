import { cn } from '@/lib/utils';

interface LogoProps {
  /** Pixel size (square). Default 36. */
  size?: number;
  className?: string;
  /** Alt text. Default "Scandrix". */
  alt?: string;
}

/**
 * Brand mark. Served straight from `public/assets/logo/logo-mark.svg`.
 *
 * Using a plain <img> here (not next/image) — the asset is a static SVG with
 * its own gradient; we don't need responsive sizing, lazy loading, or the
 * optimisation pipeline. Avoiding next/image also means we don't have to flip
 * the `dangerouslyAllowSVG` flag in next.config.
 */
export function Logo({ size = 36, className, alt = 'Scandrix' }: LogoProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/assets/logo/logo-mark.svg"
      alt={alt}
      width={size}
      height={size}
      className={cn('shrink-0', className)}
    />
  );
}
