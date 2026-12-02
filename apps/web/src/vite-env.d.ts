/// <reference types="vite/client" />

declare module '*.svg?raw' {
  const src: string
  export default src
}

/** Адрес и запасной список моделей. Значения при сборке берутся из схемы, без node:net. */
declare module 'virtual:llm-preset-base-url' {
  export const LLM_PRESET_BASE_URL: {
    readonly deepseek: string
    readonly qwen: string
    readonly xai: string
  }
  export const CONTEXT_LIMIT_DEFAULT: number
  export const UNKNOWN_MODEL_CONTEXT: number
  export const MODEL_PRESETS: {
    readonly deepseek: readonly { id: string; context: number; capabilities: { text: boolean; image_input: boolean; video_input: boolean } }[]
    readonly qwen: readonly { id: string; context: number; capabilities: { text: boolean; image_input: boolean; video_input: boolean } }[]
    readonly xai: readonly { id: string; context: number; capabilities: { text: boolean; image_input: boolean; video_input: boolean } }[]
  }
}
