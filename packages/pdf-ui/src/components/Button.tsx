import { type ButtonProps, Button as KumoButton } from '@cloudflare/kumo/components/button';

/**
 * Kumo `Button` wrapped for our density and semantics.
 *
 * Application code imports this, never `@cloudflare/kumo` directly. A dense
 * professional tool defaults to the small size and the secondary variant; a
 * caller that wants emphasis asks for it explicitly.
 */
export type AppButtonProps = ButtonProps;

/**
 * Kumo paints its two filled variants as a gradient under white text, which no accent of the dark
 * theme can carry. One flat colour, with the text colour made for it; the first child is the gradient.
 */
const FLAT = '!text-pdf-on-accent ring-0 shadow-none [&>[aria-hidden]:first-child]:hidden';
const FILLED: Partial<Record<NonNullable<ButtonProps['variant']>, string>> = {
  primary: `${FLAT} bg-pdf-accent not-disabled:hover:bg-pdf-accent-hover`,
  destructive: `${FLAT} bg-kumo-danger`,
};

/** Kumo's regular size, on the height every control of a panel or a dialog has. */
const REGULAR = 'h-pdf-control rounded-pdf-control text-sm';

export function Button({ variant = 'secondary', size = 'sm', className = '', ...props }: AppButtonProps) {
  return (
    <KumoButton
      size={size}
      variant={variant}
      className={`${FILLED[variant] ?? ''} ${size === 'base' ? REGULAR : ''} ${className}`}
      {...props}
    />
  );
}
