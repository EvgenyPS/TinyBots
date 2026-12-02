/**
 * FILE: apps/web/src/components/ui/sheet.tsx
 * НАЗНАЧЕНИЕ: ящик справа (shadcn Sheet на Radix Dialog).
 * ВХОД: open и содержимое. ВЫХОД: панель 500px внутри контейнера мастера,
 * чтобы токены .tb-wizard не терялись за порталом в body.
 */

import * as DialogPrimitive from '@radix-ui/react-dialog'
import { forwardRef, type ComponentProps, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function Sheet({ ...props }: ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root {...props} />
}

export function SheetTrigger({ ...props }: ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger {...props} />
}

export function SheetClose({ ...props }: ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close {...props} />
}

// ref нужен, чтобы поповеры порталились внутрь панели.
// Модальный ящик снимает pointer-events со всего, что снаружи панели.
export const SheetContent = forwardRef<
  HTMLDivElement,
  ComponentProps<typeof DialogPrimitive.Content> & { container?: HTMLElement | null }
>(function SheetContent({ className, children, container, ...props }, ref) {
  return (
    <DialogPrimitive.Portal container={container ?? undefined}>
      <DialogPrimitive.Overlay className="wz-sheet-overlay fixed inset-0 z-40 bg-[var(--overlay)]" />
      <DialogPrimitive.Content
        ref={ref}
        className={cn('wz-sheet fixed top-0 right-0 bottom-0 z-50 flex w-[500px] max-w-full flex-col border-l border-border bg-popover text-popover-foreground shadow-[var(--wz-shadow-lg)]', className)}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
})

export function SheetHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex items-center gap-3 border-b border-border px-5 py-4', className)} {...props} />
}

export function SheetTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title className={cn('text-[17px] font-semibold', className)} {...props} />
}

export function SheetDescription({ className, ...props }: ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description className={cn('text-[12.5px] text-muted-foreground', className)} {...props} />
}

export function SheetBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('flex flex-1 flex-col gap-4 overflow-auto px-5 py-4', className)}>{children}</div>
}

export function SheetFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex justify-end gap-2 border-t border-border px-5 py-3.5', className)} {...props} />
}
