import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary/10 text-primary',
        secondary: 'border-transparent bg-muted text-muted-foreground',
        success:
          'border-transparent bg-success/10 text-success dark:bg-success/15',
        warning:
          'border-transparent bg-warning/15 text-amber-700 dark:text-amber-300',
        destructive:
          'border-transparent bg-destructive/10 text-destructive dark:bg-destructive/15',
        outline: 'border-border bg-transparent text-foreground',
        solid: 'border-transparent bg-primary text-primary-foreground',
        'solid-destructive':
          'border-transparent bg-destructive text-destructive-foreground',
        'solid-success': 'border-transparent bg-success text-success-foreground',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { badgeVariants };
