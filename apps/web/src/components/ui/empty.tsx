/**
 * FILE: apps/web/src/components/ui/empty.tsx
 * НАЗНАЧЕНИЕ: пустая команда и ошибка загрузки мастера.
 */

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function Empty({ className, icon, title, text, children }: {
  className?: string
  icon?: ReactNode
  title: string
  text?: string
  children?: ReactNode
}) {
  return (
    <div className={cn('flex flex-col items-center gap-2.5 rounded-[18px] border border-dashed border-input bg-muted/40 px-5 py-9 text-center', className)}>
      {icon}
      <h3 className="mt-1 text-[17px] font-semibold">{title}</h3>
      {text ? <p className="max-w-[420px] text-sm text-muted-foreground">{text}</p> : null}
      {children}
    </div>
  )
}
