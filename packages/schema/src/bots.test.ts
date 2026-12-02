/**
 * FILE: packages/schema/src/bots.test.ts
 * НАЗНАЧЕНИЕ: H1 и H4 для имени ключа. Свои поля не протекают в бота Grok.
 */

import { expect, test } from 'vitest'
import { apiBotSchema, configSchema, grokBotSchema } from './index.js'

const apiBot = {
  id: 'nora',
  name: 'Нора',
  role: 'справка',
  instructions: 'Отвечай по карточке.',
  provider: 'deepseek',
  model: 'deepseek-chat',
  base_url: 'https://api.deepseek.com',
  api_key_env: 'DEEPSEEK_API_KEY',
}

test('DEEPSEEK_API_KEY проходит, чужие имена переменных нет', () => {
  expect(apiBotSchema.safeParse(apiBot).success).toBe(true)
  expect(apiBotSchema.safeParse({ ...apiBot, api_key_env: 'QWEN_API_KEY' }).success).toBe(true)
  for (const name of ['GITHUB_TOKEN', 'PATH', 'GITHUB_API_BASE', 'PORT', 'API_KEY', 'deepseek_api_key']) {
    expect(apiBotSchema.safeParse({ ...apiBot, api_key_env: name }).success, name).toBe(false)
  }
})

test('пресет deepseek и qwen подставляет официальный https, явный адрес остаётся', () => {
  const { base_url, ...withoutUrl } = apiBot
  void base_url
  const deepseek = apiBotSchema.safeParse(withoutUrl)
  expect(deepseek.success).toBe(true)
  if (deepseek.success) {
    expect(deepseek.data.base_url).toBe('https://api.deepseek.com')
  }
  const qwen = apiBotSchema.safeParse({ ...withoutUrl, provider: 'qwen', api_key_env: 'QWEN_API_KEY' })
  expect(qwen.success).toBe(true)
  if (qwen.success) {
    expect(qwen.data.base_url).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1')
  }
  expect(apiBotSchema.safeParse({ ...withoutUrl, provider: 'other' }).success).toBe(false)
  const replaced = apiBotSchema.safeParse({ ...apiBot, base_url: 'https://example.com/v1' })
  expect(replaced.success).toBe(true)
  if (replaced.success) {
    expect(replaced.data.base_url).toBe('https://example.com/v1')
  }
})

test('superRefine отвергает http вне loopback и частный адрес, https проходит', () => {
  const config = (baseUrl: string) => ({
    schema_version: 1,
    owner: { name: 'Ника', confirms_merge: true },
    data_dir: 'data',
    delivery: 'clipboard' as const,
    bots: [{ ...apiBot, base_url: baseUrl }],
    projects: [],
    economy: {
      defaults: { wake: 'mentioned_only' as const, reply_limit: 'short' as const, max_wakes_per_task: 3 },
      stale_after_hours: 6,
    },
  })
  expect(configSchema.safeParse(config('http://example.com/v1')).success).toBe(false)
  expect(configSchema.safeParse(config('https://10.0.0.1/')).success).toBe(false)
  expect(configSchema.safeParse(config('https://api.deepseek.com')).success).toBe(true)
})

test('avatarId и avatarColor необязательны и только из списков v3', () => {
  expect(apiBotSchema.safeParse({ ...apiBot, avatarId: 'grape', avatarColor: 'violet' }).success).toBe(true)
  expect(grokBotSchema.safeParse({ id: 'lead1', name: 'Ава', role: 'тимлид', avatarId: 'robo' }).success).toBe(true)
  expect(apiBotSchema.safeParse({ ...apiBot, avatar: 'assets/ava.svg', avatarId: 'mint' }).success).toBe(true)
  expect(apiBotSchema.safeParse({ ...apiBot, avatarId: 'nope' }).success).toBe(false)
  expect(apiBotSchema.safeParse({ ...apiBot, avatarColor: 'gold' }).success).toBe(false)
  expect(grokBotSchema.safeParse({ id: 'lead1', name: 'Ава', role: 'тимлид' }).success).toBe(true)
})

test('старый API-бот без capabilities и context_limit получает дефолт, Grok эти поля не берёт', () => {
  const parsed = apiBotSchema.safeParse(apiBot)
  expect(parsed.success).toBe(true)
  if (parsed.success) {
    expect(parsed.data.context_limit).toBe(65_536)
    expect(parsed.data.capabilities).toEqual({ text: true, image_input: false, video_input: false })
  }
  expect(apiBotSchema.safeParse({
    ...apiBot,
    context_limit: 32_768,
    capabilities: { image_input: true },
  }).success).toBe(true)
  const capped = apiBotSchema.safeParse({ ...apiBot, context_limit: 32_768, capabilities: { image_input: true } })
  if (capped.success) {
    expect(capped.data.capabilities).toEqual({ text: true, image_input: true, video_input: false })
  }
  expect(apiBotSchema.safeParse({ ...apiBot, context_limit: 0 }).success).toBe(false)
  expect(grokBotSchema.safeParse({
    id: 'lead1',
    name: 'Ава',
    role: 'тимлид',
    capabilities: { text: true, image_input: false, video_input: false },
  }).success).toBe(false)
})

test('у бота Grok нет полей модели, у своего бота нет grok_id и значения ключа', () => {
  expect(grokBotSchema.safeParse({ id: 'lead1', name: 'Ава', role: 'тимлид', grok_id: 'demo-ava' }).success).toBe(true)
  expect(grokBotSchema.safeParse({
    id: 'lead1',
    name: 'Ава',
    role: 'тимлид',
    model: 'grok',
  }).success).toBe(false)
  expect(apiBotSchema.safeParse({ ...apiBot, grok_id: 'demo-nora' }).success).toBe(false)
  expect(apiBotSchema.safeParse({ ...apiBot, api_key: 'demo-deepseek-key' }).success).toBe(false)
  expect(configSchema.safeParse({
    schema_version: 1,
    owner: { name: 'Ника', confirms_merge: true },
    data_dir: 'data',
    delivery: 'clipboard',
    bots: [apiBot],
    projects: [],
    economy: {
      defaults: { wake: 'mentioned_only', reply_limit: 'short', max_wakes_per_task: 3 },
      stale_after_hours: 6,
    },
    rules: { base: false },
  }).success).toBe(false)
})
