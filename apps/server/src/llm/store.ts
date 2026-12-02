/**
 * FILE: apps/server/src/llm/store.ts
 * НАЗНАЧЕНИЕ: история, расход и счётчик пробуждений в data_dir.
 * ВХОД: каталог данных и тройка бот/проект/чат. Запись через writeAtomic.
 * ВЫХОД: разобранные файлы. Битый JSON не роняет процесс.
 * Старый файл chats/<bot_id>.json не читается и не перезаписывается.
 * Счётчик живёт в файле: повторное чтение после «перезапуска» видит то же число.
 * Очередь одна на все записи модели, чтобы два пробуждения не проскочили лимит.
 */

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import {
  apiUsageSchema,
  chatLogSchema,
  statusSchema,
  taskSchema,
  wakeCountSchema,
  CHAT_LOG_LIMIT,
  type ApiUsage,
  type ChatMessage,
  type StatusReport,
  type Task,
} from '@tinybots/schema'
import { parse, stringify } from 'yaml'
import { TASK_LEASE_TTL_MS } from '../tools/limits.js'
import { redact } from '../redact.js'
import { writeAtomic } from '../store/atomic.js'

let chain: Promise<void> = Promise.resolve()

/** Второй вызов ждёт, пока первый допишет счётчик. */
export function withLlmLock<T>(job: () => Promise<T>): Promise<T> {
  const run = chain.then(job, job)
  chain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8')) as unknown
}

/** Id из конфига. Чужие символы в путь не попадают. */
const CHAT_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/

export type ChatScope = {
  botId: string
  projectId: string
  chatId: string
}

/**
 * Новая переписка лежит отдельно на каждый чат проекта.
 * Старый chats/<bot_id>.json этим путём не является и с диска не стирается.
 */
export function chatLogPath(dataDir: string, scope: ChatScope): string | null {
  if (!CHAT_SLUG.test(scope.botId) || !CHAT_SLUG.test(scope.projectId) || !CHAT_SLUG.test(scope.chatId)) {
    return null
  }
  return path.join(dataDir, 'chats', scope.botId, scope.projectId, `${scope.chatId}.json`)
}

export function readChat(dataDir: string, scope: ChatScope): { messages: ChatMessage[]; broken: boolean } {
  const file = chatLogPath(dataDir, scope)
  if (!file || !existsSync(file)) {
    return { messages: [], broken: false }
  }
  try {
    const parsed = chatLogSchema.safeParse(readJson(file))
    if (!parsed.success) {
      return { messages: [], broken: true }
    }
    return { messages: parsed.data.messages, broken: false }
  } catch {
    return { messages: [], broken: true }
  }
}

export function trimMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  if (messages.length <= CHAT_LOG_LIMIT) {
    return [...messages]
  }
  return messages.slice(messages.length - CHAT_LOG_LIMIT)
}

export async function writeChat(dataDir: string, scope: ChatScope, messages: readonly ChatMessage[], now: Date): Promise<void> {
  const file = chatLogPath(dataDir, scope)
  if (!file) {
    return
  }
  mkdirSync(path.dirname(file), { recursive: true })
  const body = {
    schema_version: 1 as const,
    updated_at: now.toISOString(),
    bot_id: scope.botId,
    messages: trimMessages(messages).map((message) => ({
      role: message.role,
      text: redact(message.text),
      at: message.at,
    })),
  }
  const parsed = chatLogSchema.safeParse(body)
  if (!parsed.success) {
    return
  }
  await writeAtomic(file, `${JSON.stringify(parsed.data, null, 2)}\n`)
}

export function readWakeCount(dataDir: string, taskId: string): number | null {
  const file = path.join(dataDir, 'wakes', `${taskId}.json`)
  if (!existsSync(file)) {
    return 0
  }
  try {
    const parsed = wakeCountSchema.safeParse(readJson(file))
    return parsed.success ? parsed.data.count : null
  } catch {
    return null
  }
}

export async function writeWakeCount(dataDir: string, taskId: string, count: number, now: Date): Promise<void> {
  const dir = path.join(dataDir, 'wakes')
  mkdirSync(dir, { recursive: true })
  const body = {
    schema_version: 1 as const,
    updated_at: now.toISOString(),
    task_id: taskId,
    count,
  }
  await writeAtomic(path.join(dir, `${taskId}.json`), `${JSON.stringify(body, null, 2)}\n`)
}

function taskFile(dataDir: string, taskId: string): string | null {
  for (const ext of ['.yaml', '.yml']) {
    const file = path.join(dataDir, 'tasks', `${taskId}${ext}`)
    if (existsSync(file)) {
      return file
    }
  }
  return null
}

export function readTask(dataDir: string, taskId: string): Task | null {
  const file = taskFile(dataDir, taskId)
  if (!file) {
    return null
  }
  try {
    const parsed = taskSchema.safeParse(parse(readFileSync(file, 'utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Действующий держатель. Просроченный until сюда не попадает и задачу в done не переводит. */
export function activeLeaseHolder(task: Task, now: Date): string | null {
  const lease = task.lease
  if (!lease) {
    return null
  }
  const until = Date.parse(lease.until)
  if (Number.isNaN(until) || until <= now.getTime()) {
    return null
  }
  return lease.holder
}

export type LeaseClaim =
  | { ok: true; task: Task }
  | { ok: false; error: 'missing' | 'held' | 'race'; holder?: string }

const LEASE_ATTEMPTS = 40
const LEASE_WAIT_MS = 15
const LEASE_LOCK_STALE_MS = 5_000

function leaseLockPath(file: string): string {
  return `${file}.lease.lock`
}

/** Эксклюзивный файл рядом с карточкой. wx не отдаёт замок двоим. Протухший замок снимаем. */
function takeLeaseLock(file: string): number | null {
  const lock = leaseLockPath(file)
  try {
    return openSync(lock, 'wx')
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : ''
    if (code !== 'EEXIST') {
      throw error
    }
  }
  try {
    if (Date.now() - statSync(lock).mtimeMs > LEASE_LOCK_STALE_MS) {
      unlinkSync(lock)
      return openSync(lock, 'wx')
    }
  } catch {
    return null
  }
  return null
}

function dropLeaseLock(file: string, fd: number): void {
  closeSync(fd)
  try {
    unlinkSync(leaseLockPath(file))
  } catch {
    // Замок уже снял тот, кто увидел его протухшим.
  }
}

/**
 * Сравнение на диске: перед rename сырой файл должен совпасть с тем, что разобрали.
 * Замок не даёт двум ходам пройти проверку до записи. Чужой lease не перезаписывается.
 * Свой продлевается. Просроченный снимается этой записью.
 */
export async function claimTaskLease(
  dataDir: string,
  taskId: string,
  holder: string,
  now: Date,
  ttlMs = TASK_LEASE_TTL_MS,
): Promise<LeaseClaim> {
  const file = taskFile(dataDir, taskId)
  if (!file) {
    return { ok: false, error: 'missing' }
  }
  const until = new Date(now.getTime() + ttlMs).toISOString()
  for (let attempt = 0; attempt < LEASE_ATTEMPTS; attempt += 1) {
    const fd = takeLeaseLock(file)
    if (fd === null) {
      await new Promise((resolve) => {
        setTimeout(resolve, LEASE_WAIT_MS)
      })
      continue
    }
    try {
      let raw: string
      try {
        raw = readFileSync(file, 'utf8')
      } catch {
        return { ok: false, error: 'missing' }
      }
      const parsed = taskSchema.safeParse(parse(raw))
      if (!parsed.success) {
        return { ok: false, error: 'missing' }
      }
      const current = activeLeaseHolder(parsed.data, now)
      if (current && current !== holder) {
        return { ok: false, error: 'held', holder: current }
      }
      const next: Task = { ...parsed.data, lease: { holder, until } }
      const body = stringify(next)
      let changed = false
      try {
        await writeAtomic(file, body, {
          beforeCommit: () => {
            const again = readFileSync(file, 'utf8')
            if (again !== raw) {
              changed = true
              throw new Error('lease_changed')
            }
          },
        })
      } catch (error) {
        if (changed) {
          continue
        }
        throw error
      }
      return { ok: true, task: next }
    } finally {
      dropLeaseLock(file, fd)
    }
  }
  return { ok: false, error: 'race' }
}

export type LeaseRelease = 'released' | 'foreign' | 'missing' | 'race'

/**
 * Снимает бронь только у держателя. Чужая действующая остаётся на карточке.
 * Зовётся после записки state done, не по таймеру.
 */
export async function releaseTaskLease(dataDir: string, taskId: string, holder: string): Promise<LeaseRelease> {
  const file = taskFile(dataDir, taskId)
  if (!file) {
    return 'missing'
  }
  for (let attempt = 0; attempt < LEASE_ATTEMPTS; attempt += 1) {
    const fd = takeLeaseLock(file)
    if (fd === null) {
      await new Promise((resolve) => {
        setTimeout(resolve, LEASE_WAIT_MS)
      })
      continue
    }
    try {
      let raw: string
      try {
        raw = readFileSync(file, 'utf8')
      } catch {
        return 'missing'
      }
      const parsed = taskSchema.safeParse(parse(raw))
      if (!parsed.success) {
        return 'missing'
      }
      if (!parsed.data.lease) {
        return 'released'
      }
      if (parsed.data.lease.holder !== holder) {
        return 'foreign'
      }
      const next: Task = { ...parsed.data }
      delete next.lease
      const body = stringify(next)
      let changed = false
      try {
        await writeAtomic(file, body, {
          beforeCommit: () => {
            const again = readFileSync(file, 'utf8')
            if (again !== raw) {
              changed = true
              throw new Error('lease_changed')
            }
          },
        })
      } catch (error) {
        if (changed) {
          continue
        }
        throw error
      }
      return 'released'
    } finally {
      dropLeaseLock(file, fd)
    }
  }
  return 'race'
}

/** Лимит пробуждений. Исполнителя и главного не трогаем, в done сами не ставим. */
export async function blockTask(dataDir: string, taskId: string, now: Date): Promise<void> {
  const file = taskFile(dataDir, taskId)
  const task = readTask(dataDir, taskId)
  if (!file || !task || task.status === 'blocked') {
    return
  }
  const next: Task = { ...task, status: 'blocked', updated_at: now.toISOString() }
  await writeAtomic(file, stringify(next))
}

export function readUsage(dataDir: string, apiKeyEnv: string): ApiUsage | null {
  const file = path.join(dataDir, 'api-usage', `${apiKeyEnv}.json`)
  if (!existsSync(file)) {
    return null
  }
  try {
    const parsed = apiUsageSchema.safeParse(readJson(file))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function usageLabel(dataDir: string, apiKeyEnv: string | null): string | null {
  if (!apiKeyEnv) {
    return null
  }
  const usage = readUsage(dataDir, apiKeyEnv)
  if (!usage || !usage.reported) {
    return 'нет данных'
  }
  return `prompt ${usage.prompt_tokens} · completion ${usage.completion_tokens}`
}

export async function addUsage(
  dataDir: string,
  apiKeyEnv: string,
  fresh: { prompt: number; completion: number; total: number } | null,
  now: Date,
): Promise<void> {
  const previous = readUsage(dataDir, apiKeyEnv)
  if (!fresh && !previous) {
    return
  }
  const dir = path.join(dataDir, 'api-usage')
  mkdirSync(dir, { recursive: true })
  const body: ApiUsage = fresh
    ? {
        schema_version: 1,
        updated_at: now.toISOString(),
        api_key_env: apiKeyEnv,
        prompt_tokens: (previous?.prompt_tokens ?? 0) + fresh.prompt,
        completion_tokens: (previous?.completion_tokens ?? 0) + fresh.completion,
        total_tokens: (previous?.total_tokens ?? 0) + fresh.total,
        reported: true,
      }
    : {
        schema_version: 1,
        updated_at: now.toISOString(),
        api_key_env: apiKeyEnv,
        prompt_tokens: previous?.prompt_tokens ?? 0,
        completion_tokens: previous?.completion_tokens ?? 0,
        total_tokens: previous?.total_tokens ?? 0,
        reported: false,
      }
  const parsed = apiUsageSchema.safeParse(body)
  if (!parsed.success) {
    return
  }
  await writeAtomic(path.join(dir, `${apiKeyEnv}.json`), `${JSON.stringify(parsed.data, null, 2)}\n`)
}

export function parseNote(raw: string): StatusReport | null {
  const trimmed = raw.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  const body = fenced?.[1] ?? trimmed
  try {
    const parsed = statusSchema.safeParse(JSON.parse(body) as unknown)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function noteBytes(dataDir: string, botId: string): string | null {
  const file = path.join(dataDir, 'status', `${botId}.json`)
  if (!existsSync(file)) {
    return null
  }
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

export async function writeNote(dataDir: string, botId: string, note: StatusReport): Promise<boolean> {
  const scrubbed: StatusReport = {
    ...note,
    links: note.links.map((item) => redact(item)),
    verified: redact(note.verified),
    not_done: redact(note.not_done),
    question_to_owner: redact(note.question_to_owner),
    ...(note.risks ? { risks: redact(note.risks) } : {}),
  }
  const parsed = statusSchema.safeParse(scrubbed)
  if (!parsed.success) {
    return false
  }
  const dir = path.join(dataDir, 'status')
  mkdirSync(dir, { recursive: true })
  await writeAtomic(path.join(dir, `${botId}.json`), `${JSON.stringify(parsed.data, null, 2)}\n`)
  return true
}
