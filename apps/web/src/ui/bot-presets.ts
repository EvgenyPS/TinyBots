/**
 * FILE: apps/web/src/ui/bot-presets.ts
 * НАЗНАЧЕНИЕ: подстановка модели, имени ключа и base_url на шаге «Боты».
 * ВХОД: провайдер и пометки, правил ли человек поле руками.
 * ВЫХОД: следующее состояние полей. Адрес берётся из LLM_PRESET_BASE_URL.
 * Смена модели не трогает ключ и адрес. Смена провайдера пересчитывает только нетронутые поля.
 * Список моделей — подсказка интерфейса, в схему конфига он не входит.
 */

// Сборка подставляет объект из packages/schema. В браузер не попадает node:net из схемы.
import {
  CONTEXT_LIMIT_DEFAULT,
  LLM_PRESET_BASE_URL,
  MODEL_PRESETS,
  UNKNOWN_MODEL_CONTEXT,
} from 'virtual:llm-preset-base-url'

/** Пункт «своя»: открывает ручной ввод и не совпадает ни с одним id модели. */
export const CUSTOM_MODEL = '__custom__'

export type ModelCaps = {
  text: boolean
  image_input: boolean
  video_input: boolean
}

type PresetRow = { id: string; context: number; capabilities: ModelCaps }

const PRESETS: Record<string, readonly PresetRow[]> = MODEL_PRESETS

/**
 * Запасной список. Живой /models его подменяет после проверки ключа.
 * DeepSeek: deepseek-flash (V4.1 Flash, по умолчанию) и deepseek-v4-pro.
 * Qwen: qwen4-max, qwen3.7-plus, qwen3.8-flash. xAI: grok-4.7, grok-4.6, grok-4.5.
 */
export const PROVIDER_MODELS: Record<string, readonly string[]> = {
  deepseek: PRESETS.deepseek?.map((item) => item.id) ?? [],
  qwen: PRESETS.qwen?.map((item) => item.id) ?? [],
  xai: PRESETS.xai?.map((item) => item.id) ?? [],
}

export { CONTEXT_LIMIT_DEFAULT }

const CONTEXT_STEPS = [8_192, 16_384, 32_768, 65_536, 131_072, 262_144, 524_288, 1_000_000]

export function presetRow(provider: string, model: string): PresetRow | undefined {
  return PRESETS[provider]?.find((item) => item.id === model)
}

/** Потолок ползунка. Своя модель и «Другой» не поднимаются выше 64K. */
export function contextCeiling(provider: string, model: string, custom: boolean): number {
  if (custom || provider === 'other') {
    return UNKNOWN_MODEL_CONTEXT
  }
  return presetRow(provider, model)?.context ?? UNKNOWN_MODEL_CONTEXT
}

export function contextOptions(max: number): number[] {
  const steps = CONTEXT_STEPS.filter((step) => step <= max)
  if (!steps.includes(max)) {
    steps.push(max)
  }
  return steps.length > 0 ? steps : [Math.min(CONTEXT_LIMIT_DEFAULT, max)]
}

export function formatContext(value: number): string {
  if (value === 1_000_000) {
    return '1M'
  }
  if (value % 1024 === 0 && value >= 1024) {
    const kilos = value / 1024
    return kilos >= 1024 ? `${kilos / 1024}M` : `${kilos}K`
  }
  if (value % 1000 === 0) {
    return value >= 1_000_000 ? `${value / 1_000_000}M` : `${value / 1000}K`
  }
  return String(value)
}

/** Какие переключатели показывать. У своей модели и «Другого» все три, по умолчанию включён только текст. */
export function capabilityCeiling(provider: string, model: string, custom: boolean): ModelCaps {
  if (custom || provider === 'other') {
    return { text: true, image_input: true, video_input: true }
  }
  const row = presetRow(provider, model)
  if (!row) {
    return { text: true, image_input: true, video_input: true }
  }
  return { text: true, image_input: row.capabilities.image_input, video_input: row.capabilities.video_input }
}

export function defaultCapabilities(provider: string, model: string, custom: boolean): ModelCaps {
  const ceiling = capabilityCeiling(provider, model, custom)
  if (custom || provider === 'other' || !presetRow(provider, model)) {
    return { text: true, image_input: false, video_input: false }
  }
  return { text: true, image_input: ceiling.image_input, video_input: ceiling.video_input }
}

/** Имя переменной, под которым лаунчер хранит ключ. Само значение сюда не пишется. */
export const PROVIDER_KEY_ENV: Record<string, string> = {
  deepseek: 'DEEPSEEK_API_KEY',
  qwen: 'QWEN_API_KEY',
  xai: 'XAI_API_KEY',
}

/** Как провайдер называется в мастере. «Grok (xAI)» — не «Grok Bot». */
export const PROVIDER_LABEL: Record<string, string> = {
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  xai: 'Grok (xAI)',
  other: 'Другой',
}

const KEY_ENV = /^[A-Z][A-Z0-9_]*_API_KEY$/

/**
 * Один ключ на провайдера. Все боты этого провайдера пишут одно и то же api_key_env.
 * У «Другого» имя общее, его задают на шаге «Ключи».
 */
export function sharedKeyEnv(provider: string, otherName = 'OTHER_API_KEY'): string {
  const preset = PROVIDER_KEY_ENV[provider]
  if (preset) {
    return preset
  }
  const custom = otherName.trim()
  return KEY_ENV.test(custom) ? custom : 'OTHER_API_KEY'
}

export type ProviderFields = {
  provider: string
  model: string
  modelCustom: boolean
  modelTouched: boolean
  baseUrl: string
  baseUrlTouched: boolean
  apiKeyEnv: string
  apiKeyEnvTouched: boolean
}

export function listedModels(provider: string): readonly string[] {
  return PROVIDER_MODELS[provider] ?? []
}

/** Официальный адрес из схемы. Своего второго списка адресов нет. */
export function presetBaseUrl(provider: string): string {
  if (provider === 'deepseek' || provider === 'qwen' || provider === 'xai') {
    return LLM_PRESET_BASE_URL[provider]
  }
  return ''
}

export function presetKeyEnv(provider: string): string {
  return PROVIDER_KEY_ENV[provider] ?? ''
}

/**
 * Провайдер сменился.
 * Поле с modelTouched / baseUrlTouched / apiKeyEnvTouched остаётся как ввёл человек.
 */
export function applyProvider(fields: ProviderFields, provider: string): ProviderFields {
  const models = listedModels(provider)
  const next: ProviderFields = { ...fields, provider }
  if (!fields.modelTouched) {
    next.model = models[0] ?? ''
    next.modelCustom = models.length === 0
  }
  if (!fields.baseUrlTouched) {
    next.baseUrl = presetBaseUrl(provider)
  }
  if (!fields.apiKeyEnvTouched) {
    next.apiKeyEnv = presetKeyEnv(provider)
  }
  return next
}

/** Выбор из списка. Это уже решение человека: смена провайдера модель не подменит. */
export function selectListedModel(fields: ProviderFields, model: string): ProviderFields {
  return { ...fields, model, modelCustom: false, modelTouched: true }
}

/** «Своя» оставляет уже набранный текст, чтобы его можно было поправить. */
export function selectCustomModel(fields: ProviderFields): ProviderFields {
  return { ...fields, modelCustom: true, modelTouched: true }
}

export function editCustomModel(fields: ProviderFields, model: string): ProviderFields {
  return { ...fields, model, modelCustom: true, modelTouched: true }
}

export function editBaseUrl(fields: ProviderFields, baseUrl: string): ProviderFields {
  return { ...fields, baseUrl, baseUrlTouched: true }
}

export function editKeyEnv(fields: ProviderFields, apiKeyEnv: string): ProviderFields {
  return { ...fields, apiKeyEnv, apiKeyEnvTouched: true }
}

/** В списке нет такой модели — показываем ручной ввод, текст не стираем. */
export function modelSelectValue(fields: ProviderFields, models: readonly string[] = listedModels(fields.provider)): string {
  if (fields.modelCustom || !models.includes(fields.model)) {
    return CUSTOM_MODEL
  }
  return fields.model
}

export function showCustomModel(fields: ProviderFields): boolean {
  return modelSelectValue(fields) === CUSTOM_MODEL
}
