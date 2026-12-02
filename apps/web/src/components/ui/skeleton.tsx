/**
 * FILE: apps/web/src/components/ui/skeleton.tsx
 * НАЗНАЧЕНИЕ: плашка загрузки. Без своей анимации: движение мастера живёт в wizard.css.
 */

import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-md bg-muted', className)} {...props} />
}
