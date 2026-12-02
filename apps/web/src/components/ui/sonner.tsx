/**
 * FILE: apps/web/src/components/ui/sonner.tsx
 * НАЗНАЧЕНИЕ: тост «бот убран · вернуть». Sonner рисует его сам, тема берётся с мастера.
 */

import { Toaster as Sonner, toast } from 'sonner'

export function Toaster() {
  return (
    <Sonner
      position="bottom-center"
      toastOptions={{
        className: 'wz-toast',
      }}
    />
  )
}

export { toast }
