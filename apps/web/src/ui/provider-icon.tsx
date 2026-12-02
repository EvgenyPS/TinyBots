/**
 * FILE: apps/web/src/ui/provider-icon.tsx
 * НАЗНАЧЕНИЕ: знаки провайдеров в мастере. SVG лежат рядом как исходники.
 * ВХОД: id провайдера. ВЫХОД: текущий цвет обводки, без сети.
 */

import deepseek from '../icons/tb-provider-deepseek.svg?raw'
import qwen from '../icons/tb-provider-qwen.svg?raw'
import xai from '../icons/tb-provider-xai.svg?raw'

const MARKS: Record<string, string> = { deepseek, qwen, xai }

export function ProviderIcon({ id, className }: { id: string; className?: string }) {
  const svg = MARKS[id]
  if (!svg) {
    return <span className={className} aria-hidden>API</span>
  }
  return <span className={className} aria-hidden dangerouslySetInnerHTML={{ __html: svg }} />
}
