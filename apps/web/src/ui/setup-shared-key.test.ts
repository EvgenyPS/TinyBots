/**
 * FILE: apps/web/src/ui/setup-shared-key.test.ts
 * НАЗНАЧЕНИЕ: один api_key_env на всех ботов провайдера и пустой список проектов.
 */

import { expect, test } from 'vitest'
import { sharedKeyEnv } from './bot-presets.js'
import { buildConfig, emptyBot, emptyForm, type BotForm } from './setup-model.js'

function apiBot(patch: Partial<BotForm>): BotForm {
  return {
    ...emptyBot(),
    name: 'Нора',
    role: 'код',
    api: true,
    provider: 'deepseek',
    model: 'deepseek-chat',
    instructions: 'Коротко.',
    idTouched: true,
    projectTools: 'read',
    ...patch,
  }
}

function ready() {
  const form = emptyForm()
  form.ownerName = 'Ника'
  form.firstProject = 'setup'
  form.bots = [
    apiBot({ name: 'Нора', id: 'nora-bot', model: 'deepseek-chat' }),
    apiBot({ name: 'Тим', id: 'tim-bot', model: 'deepseek-reasoner' }),
  ]
  form.projectTitle = 'Игра'
  form.projectId = 'igra'
  form.lead = 'nora-bot'
  form.executor = 'tim-bot'
  form.chatTitle = 'Общий'
  form.chatId = 'obschij'
  form.chatLead = 'nora-bot'
  form.members = ['nora-bot', 'tim-bot']
  form.sourcePath = 'app'
  form.probe = { path: 'app', git: false, warning: 'вкладка Git будет скрыта' }
  return form
}

test('два бота DeepSeek получают один DEEPSEEK_API_KEY', () => {
  const built = buildConfig(ready())
  expect(built.ok).toBe(true)
  if (!built.ok) return
  const bots = built.config.bots as Array<{ api_key_env?: string }>
  expect(bots.map((bot) => bot.api_key_env)).toEqual(['DEEPSEEK_API_KEY', 'DEEPSEEK_API_KEY'])
  expect(JSON.stringify(built.config)).not.toContain('sk-')
})

test('xAI пишет XAI_API_KEY, у «Другого» общее имя', () => {
  expect(sharedKeyEnv('xai')).toBe('XAI_API_KEY')
  expect(sharedKeyEnv('other', 'STUDIO_API_KEY')).toBe('STUDIO_API_KEY')
  const form = ready()
  form.bots = [apiBot({ id: 'grok-bot', provider: 'xai', model: 'my-grok', modelCustom: true })]
  form.lead = 'grok-bot'
  form.executor = 'grok-bot'
  form.chatLead = 'grok-bot'
  form.members = ['grok-bot']
  const built = buildConfig(form)
  expect(built.ok).toBe(true)
  if (!built.ok) return
  const bot = (built.config.bots as Array<{ api_key_env?: string; base_url?: string }>)[0]
  expect(bot?.api_key_env).toBe('XAI_API_KEY')
  expect(bot?.base_url).toBe('https://api.x.ai/v1')
})

test('пропуск проекта оставляет projects пустым и выключает доступ к папке', () => {
  const form = ready()
  form.firstProject = 'skip'
  const built = buildConfig(form)
  expect(built.ok).toBe(true)
  if (!built.ok) return
  expect(built.config.projects).toEqual([])
  const bots = built.config.bots as Array<{ project_tools?: string; apply_mode?: string; executor_for_merge?: boolean }>
  expect(bots.every((bot) => bot.project_tools === 'off')).toBe(true)
  expect(bots.some((bot) => bot.apply_mode !== undefined)).toBe(false)
  expect(bots.some((bot) => bot.executor_for_merge === true)).toBe(false)
})
