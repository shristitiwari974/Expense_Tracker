import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useIsMobile } from '@/hooks/use-app';
import { cn } from '@/lib/utils';

/**
 * Side drawer on desktop, bottom sheet on phones. Same content either way; the title is always
 * present for screen readers (visually hidden when `hideTitle`).
 */
export function ResponsiveSheet({ open, onOpenChange, title, description, hideTitle, children, footer, wide }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; description?: ReactNode; hideTitle?: boolean;
  children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const mobile = useIsMobile();
  if (mobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} repositionInputs={false}>
        <DrawerContent className="max-h-[92dvh]">
          <DrawerHeader className={cn('px-5 text-left', hideTitle && 'sr-only')}>
            <DrawerTitle className="font-display text-3xl font-normal">{title}</DrawerTitle>
            {description ? <DrawerDescription>{description}</DrawerDescription> : <DrawerDescription className="sr-only">{title}</DrawerDescription>}
          </DrawerHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6">{children}</div>
          {footer && <div className="border-t bg-background px-5 py-3 pb-safe">{footer}</div>}
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className={cn('flex w-full flex-col gap-0 border-l p-0 sm:max-w-[460px]', wide && 'sm:max-w-[560px]')}>
        <SheetHeader className={cn('border-b px-7 pt-7 pb-5', hideTitle && 'sr-only')}>
          <SheetTitle className="font-display text-4xl font-normal leading-none">{title}</SheetTitle>
          {description ? <SheetDescription>{description}</SheetDescription> : <SheetDescription className="sr-only">{title}</SheetDescription>}
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-7 py-6">{children}</div>
        {footer && <div className="border-t px-7 py-4">{footer}</div>}
      </SheetContent>
    </Sheet>
  );
}

export function ConfirmDialog({ open, onOpenChange, title, body, confirmLabel = 'Confirm', danger, busy, onConfirm, children }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean;
  busy?: boolean; onConfirm: () => void; children?: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-3xl font-normal">{title}</DialogTitle>
          {body ? <DialogDescription>{body}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
        </DialogHeader>
        {children}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button variant={danger ? 'destructive' : 'default'} onClick={onConfirm} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />} {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Label + control + error/hint, wired for screen readers via ids. */
export function FormField({ id, label, error, hint, children, className }: {
  id: string; label: ReactNode; error?: string; hint?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id} className="text-[13px] font-normal text-muted-foreground">{label}</Label>
      {children}
      {error ? <p id={`${id}-error`} role="alert" className="text-xs text-danger">{error}</p>
        : hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function Notice({ tone = 'neutral', children, className, action }: {
  tone?: 'neutral' | 'warning' | 'danger' | 'positive'; children: ReactNode; className?: string; action?: ReactNode;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('flex items-start gap-3 rounded-lg border px-3.5 py-3 text-sm',
        tone === 'warning' && 'border-warning/30 bg-warning-soft',
        tone === 'danger' && 'border-danger/30 bg-danger-soft',
        tone === 'positive' && 'border-positive/30 bg-lime/25',
        tone === 'neutral' && 'bg-secondary/60', className)}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

/** Pill-style single choice (wraps a radiogroup for a11y). */
export function Segments<T extends string>({ value, onChange, options, label, className, size = 'md' }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; label: string; className?: string; size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('inline-flex rounded-full border bg-card p-0.5', className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
            className={cn('relative rounded-full px-3.5 font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
              size === 'sm' ? 'h-7 text-xs' : 'h-8 text-[13px]',
              on ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
