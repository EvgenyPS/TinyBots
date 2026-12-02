/**
 * FILE: apps/web/src/components/ui/toggle.tsx
 * НАЗНАЧЕНИЕ: чип участника чата. aria-pressed говорит, выбран ли бот.
 */

import * as TogglePrimitive from '@radix-ui/react-toggle'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Toggle({ className, ...props }: ComponentProps<typeof TogglePrimitive.Root>) {
  return (
    <TogglePrimitive.Root
      className={cn('inline-flex h-10 items-center gap-2 rounded-full border border-border bg-card pr-3.5 pl-1 text-[13.5px] font-semibold data-[state=on]:border-primary data-[state=on]:bg-accent data-[state=on]:shadow-[0_0_0_1px_var(--primary)]', className)}
      {...props}
    />
  )
}
