/**
 * FILE: apps/web/src/components/ui/avatar.tsx
 * НАЗНАЧЕНИЕ: рамка аватара бота. Картинку внутрь кладёт вызывающий код.
 */

import * as AvatarPrimitive from '@radix-ui/react-avatar'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Avatar({ className, ...props }: ComponentProps<typeof AvatarPrimitive.Root>) {
  return <AvatarPrimitive.Root className={cn('grid place-items-center overflow-hidden rounded-xl bg-[color-mix(in_oklab,var(--bot-color,var(--primary))_18%,var(--card))]', className)} {...props} />
}

export function AvatarFallback({ className, ...props }: ComponentProps<typeof AvatarPrimitive.Fallback>) {
  return <AvatarPrimitive.Fallback className={cn('text-xs font-semibold text-muted-foreground', className)} {...props} />
}
