/**
 * FILE: apps/server/src/llm/turn.ts
 * НАЗНАЧЕНИЕ: один ход своего бота — чат в пульте или бриф по задаче.
 * ВХОД: конфиг, id бота или задача. Ключ по api_key_env: хранилище ОС не дольше 2 с, затем окружение.
 * ВЫХОД: текст ответа. Записка пишется только из брифа и только если она проходит statusSchema.
 * Задача из записки не становится done, мерж не стартует, lead и assignee не меняются.
 * Пробуждение — отправка брифа. Счётчик на диске, четвёртый ход при лимите 3 до модели не доходит.
 */

import { clampContextLimit, isApiBot, type ApiBot, type ChatMessage, type LauncherConfig } from '@tinybots/schema'
import { composeBrief } from '../briefs/compose.js'
import type { LeadBot } from '../briefs/lead.js'
import { loadConfigAt, resolveDataDir, selectConfigRequest, type ConfigFailure } from '../config/load.js'
import type { LaunchOptions } from '../launcher/view.js'
import { completeChat, type LlmResult } from './client.js'
import { statusResponseFormat, type ResponseFormat } from './format.js'
import { buildModelMessages } from './context.js'
import { openTools } from '../tools/access.js'
import { runToolLoop } from '../tools/loop.js'
import { redact } from '../redact.js'
import { listBotSecrets } from '../secrets/meta.js'
import { httpToolDefinition, runHttpRequest } from '../secrets/request.js'
import { briefUserText, rulesBaseText, systemPrompt } from './prompt.js'
import { readApiKey } from './secret.js'
import type { Resolver } from './ssrf.js'
import { ensureBaseUrl } from './ssrf.js'
import {
  activeLeaseHolder,
  addUsage,
  blockTask,
  claimTaskLease,
  releaseTaskLease,
  parseNote,
  chatLogPath,
  readChat,
  type ChatScope,
  readTask,
  readWakeCount,
  usageLabel,
  withLlmLock,
  writeChat,
  writeNote,
  writeWakeCount,
} from './store.js'

export type TurnDeps = {
  fetchImpl?: typeof fetch
  lookup?: Resolver
  sleep?: (ms: number) => Promise<void>
  now?: () => Date
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
}

export type TurnOk = {
  ok: true
  reply: string
  usage_label: string
  note: 'saved' | 'rejected' | 'none'
  messages: ChatMessage[]
  text?: string
  recipient?: string
  channel?: 'api'
  tools?: string[]
}

export type TurnFail = {
  ok: false
  error: string
  message: string
  status: 404 | 409 | 422 | 502
}

export type TurnResult = TurnOk | TurnFail

function botsOf(config: LauncherConfig): LeadBot[] {
  return config.bots.map((bot) => ({
    id: bot.id,
    name: bot.name,
    paused: bot.paused === true,
    grok_id: 'grok_id' in bot ? bot.grok_id ?? null : null,
    transport: isApiBot(bot) ? 'api' : 'grok',
  }))
}

/** Тройка из конфига. Пустой или кривой id не открывает общий файл бота. */
function threadOf(botId: string, projectId: string | undefined, chatId: string | undefined): ChatScope | null {
  if (!projectId || !chatId) {
    return null
  }
  const scope = { botId, projectId, chatId }
  return chatLogPath('.', scope) ? scope : null
}

function fail(error: string, message: string, status: TurnFail['status']): TurnFail {
  return { ok: false, error, message, status }
}

function upstream(result: Extract<LlmResult, { ok: false }>): TurnFail {
  return fail(result.error, result.message, 502)
}

type Ready = {
  config: LauncherConfig
  dataDir: string
  configDir: string
  now: Date
}

function openConfig(root: string, options: LaunchOptions | undefined, deps: TurnDeps): Ready | TurnFail | ConfigFailure {
  const loaded = loadConfigAt(root, selectConfigRequest(root, options?.configPath))
  if (!loaded.ok) {
    return loaded
  }
  const dataDir = resolveDataDir(root, loaded.directory, loaded.config.data_dir)
  if (!dataDir.ok) {
    return fail('config', dataDir.reason, 422)
  }
  return {
    config: loaded.config,
    dataDir: dataDir.dir,
    configDir: loaded.directory,
    now: deps.now?.() ?? options?.now?.() ?? new Date(),
  }
}

function asReady(opened: Ready | TurnFail | ConfigFailure): Ready | TurnFail {
  if ('status' in opened) {
    return opened
  }
  if (!('config' in opened)) {
    return fail('config', opened.reason, 422)
  }
  return opened
}

function replyOf(config: LauncherConfig, projectId: string | undefined, chatId: string | undefined): 'short' | 'long' {
  if (projectId && chatId) {
    const project = config.projects.find((item) => item.id === projectId)
    const chat = project?.chats.find((item) => item.id === chatId)
    if (chat) {
      return chat.economy.reply_limit
    }
  }
  return config.economy.defaults.reply_limit
}

type Spoken = LlmResult & { proposalId?: string | null; tools?: string[] }

async function speak(
  root: string,
  bot: ApiBot,
  user: string,
  replyLimit: 'short' | 'long',
  deps: TurnDeps,
  scope?: {
    config: LauncherConfig
    dataDir: string
    configDir: string
    now: Date
    projectId?: string
    chatId?: string
    taskId?: string
  },
  responseFormat?: ResponseFormat,
): Promise<Spoken | TurnFail> {
  if (bot.paused === true) {
    return fail('paused', `Бот ${bot.name} на паузе.`, 409)
  }
  const key = await readApiKey(bot.api_key_env, deps.env)
  if (!key.ok) {
    return fail('no_key', 'Ключа нет.', 422)
  }
  const allowed = await ensureBaseUrl(bot.base_url, deps.lookup)
  if (!allowed.ok) {
    return fail('ssrf', 'Адрес модели не разрешён.', 422)
  }
  let rules = ''
  try {
    rules = rulesBaseText(root)
  } catch {
    return fail('rules', 'Базовые правила не прочитались.', 422)
  }
  const visible = scope ? listBotSecrets(scope.dataDir, bot.id) : []
  const system = systemPrompt({
    role: bot.role,
    instructions: bot.instructions,
    rulesBase: rules,
    replyLimit,
    secrets: visible,
  })
  const thread = scope ? threadOf(bot.id, scope.projectId, scope.chatId) : null
  // Ход по задаче — только бриф. Чужой проект и чужой чат сюда не подмешиваются.
  const history = thread && scope && !scope.taskId ? readChat(scope.dataDir, thread).messages : []
  const limit = clampContextLimit(bot.provider, bot.model, bot.context_limit ?? 65_536)
  const messages = buildModelMessages({ system, history, user, limit })
  const channel = scope && visible.length > 0
    ? {
      definition: httpToolDefinition(visible),
      run: (args: string, signal: AbortSignal) => runHttpRequest({
        dataDir: scope.dataDir,
        botId: bot.id,
        argsText: args,
        signal,
      }),
    }
    : null
  const gate = scope
    ? await openTools({
      root,
      config: scope.config,
      bot,
      projectId: scope.projectId,
      chatId: scope.chatId,
      taskId: scope.taskId,
      dataDir: scope.dataDir,
      configDir: scope.configDir,
      now: scope.now,
    })
    : null
  if (gate && gate.ok === false) {
    return fail('tools', gate.message, 422)
  }
  if (!gate && !channel) {
    return completeChat({
      baseUrl: bot.base_url,
      apiKey: key.value,
      model: bot.model,
      system,
      user,
      messages,
      fetchImpl: deps.fetchImpl,
      lookup: deps.lookup,
      sleep: deps.sleep,
      timeoutMs: deps.timeoutMs,
      responseFormat,
    })
  }
  const loop = await runToolLoop({
    baseUrl: bot.base_url,
    apiKey: key.value,
    model: bot.model,
    system,
    user,
    messages,
    contextLimit: limit,
    ctx: gate && gate.ok ? gate.ctx : undefined,
    offerPropose: gate && gate.ok ? gate.offerPropose : false,
    channel: channel ?? undefined,
    fetchImpl: deps.fetchImpl,
    lookup: deps.lookup,
    sleep: deps.sleep,
    timeoutMs: deps.timeoutMs,
    responseFormat,
  })
  if (!loop.ok) {
    if (loop.error === 'deadline' || loop.error === 'limit') {
      return { ok: true, text: loop.message, usage: loop.usage, toolCalls: [], proposalId: null }
    }
    return { ok: false, error: loop.error === 'unauthorized' || loop.error === 'rate_limit' || loop.error === 'timeout' || loop.error === 'too_large' || loop.error === 'ssrf' || loop.error === 'redirect' || loop.error === 'network' || loop.error === 'bad_response' ? loop.error : 'network', message: loop.message, proposalId: null }
  }
  const text = loop.proposalId && !loop.text.includes(loop.proposalId)
    ? `${loop.text}\nпредложение ${loop.proposalId}`
    : loop.text
  return { ok: true, text, usage: loop.usage, toolCalls: [], proposalId: loop.proposalId, tools: loop.tools }
}

export async function deliverChat(input: {
  root: string
  options?: LaunchOptions
  botId: string
  text: string
  projectId?: string
  chatId?: string
  deps?: TurnDeps
}): Promise<TurnResult> {
  const deps = input.deps ?? {}
  return withLlmLock(async () => {
    const ready = asReady(openConfig(input.root, input.options, deps))
    if (!('config' in ready)) {
      return ready
    }
    const bot = ready.config.bots.find((item) => item.id === input.botId)
    if (!bot) {
      return fail('not_found', 'Бот не найден.', 404)
    }
    if (!isApiBot(bot)) {
      return fail('grok', 'У этого бота чат открывается ссылкой grokbot.', 422)
    }
    const spoken = await speak(
      input.root,
      bot,
      redact(input.text),
      replyOf(ready.config, input.projectId, input.chatId),
      deps,
      {
        config: ready.config,
        dataDir: ready.dataDir,
        configDir: ready.configDir,
        now: ready.now,
        projectId: input.projectId,
        chatId: input.chatId,
      },
    )
    if (!('ok' in spoken) || spoken.ok === false) {
      return 'status' in spoken ? spoken : upstream(spoken)
    }
    const reply = redact(spoken.text)
    const at = ready.now.toISOString()
    const thread = threadOf(bot.id, input.projectId, input.chatId)
    const previous = thread ? readChat(ready.dataDir, thread).messages : []
    const messages = [
      ...previous,
      { role: 'user' as const, text: input.text, at },
      { role: 'assistant' as const, text: reply, at },
    ]
    if (thread) {
      await writeChat(ready.dataDir, thread, messages, ready.now)
    }
    await addUsage(ready.dataDir, bot.api_key_env, spoken.usage, ready.now)
    const tools = spoken.tools?.filter((name) => name.length > 0) ?? []
    return {
      ok: true,
      reply,
      usage_label: usageLabel(ready.dataDir, bot.api_key_env) ?? 'нет данных',
      note: 'none',
      messages: thread ? readChat(ready.dataDir, thread).messages : messages,
      ...(tools.length > 0 ? { tools } : {}),
    }
  })
}

export async function deliverBrief(input: {
  root: string
  options?: LaunchOptions
  projectId: string
  chatId: string
  taskId: string
  deps?: TurnDeps
}): Promise<TurnResult> {
  const deps = input.deps ?? {}
  return withLlmLock(async () => {
    const ready = asReady(openConfig(input.root, input.options, deps))
    if (!('config' in ready)) {
      return ready
    }
    const project = ready.config.projects.find((item) => item.id === input.projectId)
    const chat = project?.chats.find((item) => item.id === input.chatId)
    const task = readTask(ready.dataDir, input.taskId)
    if (!project || !chat || !task || task.project !== project.id || task.chat !== chat.id) {
      return fail('not_found', 'Задача не найдена.', 404)
    }
    const composed = composeBrief({
      bots: botsOf(ready.config),
      chatLeadId: chat.lead,
      projectLeadId: project.lead,
      task,
    })
    if (!composed.ok) {
      return fail(composed.error, composed.message, 409)
    }
    if (composed.channel !== 'api') {
      return fail('grok', 'Этот главный открывается ссылкой grokbot.', 422)
    }
    const bot = ready.config.bots.find((item) => item.id === composed.lead_id)
    if (!bot || !isApiBot(bot)) {
      return fail('grok', 'Этот главный открывается ссылкой grokbot.', 422)
    }
    if (bot.paused === true) {
      return fail('paused', `Бот ${bot.name} на паузе.`, 409)
    }
    const limit = ready.config.economy.defaults.max_wakes_per_task
    const count = readWakeCount(ready.dataDir, task.id)
    if (count === null) {
      return fail('wakes', 'Счётчик пробуждений не читается.', 422)
    }
    const heldBy = activeLeaseHolder(task, ready.now)
    if (heldBy && heldBy !== bot.id) {
      const name = ready.config.bots.find((item) => item.id === heldBy)?.name ?? heldBy
      return fail('lease', `Задачу держит ${name}. Модель не вызывалась.`, 409)
    }
    if (count >= limit) {
      await blockTask(ready.dataDir, task.id, ready.now)
      return fail('wake_limit', 'Лимит пробуждений. Задача в блоке.', 409)
    }
    const key = await readApiKey(bot.api_key_env, deps.env)
    if (!key.ok) {
      return fail('no_key', 'Ключа нет.', 422)
    }
    const allowed = await ensureBaseUrl(bot.base_url, deps.lookup)
    if (!allowed.ok) {
      return fail('ssrf', 'Адрес модели не разрешён.', 422)
    }
    try {
      rulesBaseText(input.root)
    } catch {
      return fail('rules', 'Базовые правила не прочитались.', 422)
    }
    const claimed = await claimTaskLease(ready.dataDir, task.id, bot.id, ready.now)
    if (!claimed.ok) {
      if (claimed.error === 'held') {
        const who = claimed.holder ?? 'другой'
        const name = ready.config.bots.find((item) => item.id === who)?.name ?? who
        return fail('lease', `Задачу держит ${name}. Модель не вызывалась.`, 409)
      }
      return fail('lease', 'Бронь задачи не записалась. Модель не вызывалась.', 409)
    }
    await writeWakeCount(ready.dataDir, task.id, count + 1, ready.now)
    const briefText = redact(composed.text)
    const spoken = await speak(
      input.root,
      bot,
      briefUserText(briefText),
      task.reply_limit,
      deps,
      {
        config: ready.config,
        dataDir: ready.dataDir,
        configDir: ready.configDir,
        now: ready.now,
        projectId: project.id,
        chatId: chat.id,
        taskId: task.id,
      },
      statusResponseFormat(),
    )
    if (!spoken.ok) {
      return 'status' in spoken ? spoken : upstream(spoken)
    }
    const reply = redact(spoken.text)
    const note = parseNote(reply)
    await addUsage(ready.dataDir, bot.api_key_env, spoken.usage, ready.now)
    if (!note) {
      return fail('note', 'Ответ не прошёл схему сдачи. Записка не записана, ход в чат не попал.', 422)
    }
    const saved = await writeNote(ready.dataDir, bot.id, note)
    if (!saved) {
      return fail('note', 'Ответ не прошёл схему сдачи. Записка не записана, ход в чат не попал.', 422)
    }
    if (note.state === 'done') {
      await releaseTaskLease(ready.dataDir, task.id, bot.id)
    }
    const at = ready.now.toISOString()
    const thread = threadOf(bot.id, project.id, chat.id)
    const previous = thread ? readChat(ready.dataDir, thread).messages : []
    if (thread) {
      await writeChat(ready.dataDir, thread, [
        ...previous,
        { role: 'user', text: briefText, at },
        { role: 'assistant', text: reply, at },
      ], ready.now)
    }
    return {
      ok: true,
      reply,
      text: briefText,
      recipient: composed.recipient,
      channel: 'api',
      usage_label: usageLabel(ready.dataDir, bot.api_key_env) ?? 'нет данных',
      note: 'saved',
      messages: thread ? readChat(ready.dataDir, thread).messages : [
        ...previous,
        { role: 'user', text: briefText, at },
        { role: 'assistant', text: reply, at },
      ],
    }
  })
}
