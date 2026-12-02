/**
 * FILE: packages/schema/src/models.ts
 * НАЗНАЧЕНИЕ: запасной список моделей 0.3.5 и их потолок контекста.
 * ВХОД: провайдер и id модели из конфига.
 * ВЫХОД: максимум токенов. Неизвестная модель получает консервативные 64K.
 * Файл не тянет node:net: его же кладёт в браузер сборка страницы.
 *
 * Источники (декабрь 2026):
 * - DeepSeek: https://api-docs.deepseek.com/quick_start/pricing — deepseek-flash и deepseek-v4-pro, контекст 1M.
 *   Vision есть только у flash. Видео в таблице возможностей нет.
 * - Qwen Model Studio, страница «Text generation and visual understanding» (обновлена 2026-11-16):
 *   qwen4-max, qwen3.7-plus, qwen3.8-flash, контекст 1M. Текст, изображения и видео у всех трёх,
 *   отдельная VL-модель для видео не нужна.
 * - xAI: https://docs.x.ai/developers/models — grok-4.7, grok-4.6, grok-4.5, контекст 500 000.
 *   На вход текст и изображение, видео на вход не заявлено.
 */

export const CONTEXT_LIMIT_DEFAULT = 65_536

/** Потолок, если id нет в запасном списке. Совпадает с лимитом бота по умолчанию. */
export const UNKNOWN_MODEL_CONTEXT = 65_536

export type ModelCapabilities = {
  readonly text: true
  readonly image_input: boolean
  readonly video_input: boolean
}

export type ModelPreset = {
  readonly id: string
  readonly context: number
  readonly capabilities: ModelCapabilities
}

export const MODEL_PRESETS = {
  deepseek: [
    {
      id: 'deepseek-flash',
      context: 1_000_000,
      capabilities: { text: true, image_input: true, video_input: false },
    },
    {
      id: 'deepseek-v4-pro',
      context: 1_000_000,
      capabilities: { text: true, image_input: false, video_input: false },
    },
  ],
  qwen: [
    {
      id: 'qwen4-max',
      context: 1_000_000,
      capabilities: { text: true, image_input: true, video_input: true },
    },
    {
      id: 'qwen3.7-plus',
      context: 1_000_000,
      capabilities: { text: true, image_input: true, video_input: true },
    },
    {
      id: 'qwen3.8-flash',
      context: 1_000_000,
      capabilities: { text: true, image_input: true, video_input: true },
    },
  ],
  xai: [
    {
      id: 'grok-4.7',
      context: 500_000,
      capabilities: { text: true, image_input: true, video_input: false },
    },
    {
      id: 'grok-4.6',
      context: 500_000,
      capabilities: { text: true, image_input: true, video_input: false },
    },
    {
      id: 'grok-4.5',
      context: 500_000,
      capabilities: { text: true, image_input: true, video_input: false },
    },
  ],
} as const satisfies Record<string, readonly ModelPreset[]>

export type PresetProvider = keyof typeof MODEL_PRESETS

export function modelPreset(provider: string, model: string): ModelPreset | undefined {
  const list = MODEL_PRESETS[provider as PresetProvider]
  return list?.find((item) => item.id === model)
}

/** Потолок контекста модели. Чужой id не поднимаем выше 64K. */
export function modelContextMax(provider: string, model: string): number {
  return modelPreset(provider, model)?.context ?? UNKNOWN_MODEL_CONTEXT
}

/** Просьба бота не может превысить потолок модели. */
export function clampContextLimit(provider: string, model: string, requested: number): number {
  const max = modelContextMax(provider, model)
  if (!Number.isFinite(requested)) {
    return Math.min(CONTEXT_LIMIT_DEFAULT, max)
  }
  const asked = Math.floor(requested)
  if (asked < 1) {
    return Math.min(CONTEXT_LIMIT_DEFAULT, max)
  }
  return Math.min(asked, max)
}
