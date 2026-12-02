/**
 * FILE: apps/server/src/secrets/check.ts
 * НАЗНАЧЕНИЕ: этап 2 проверки ключа. Тонкая обёртка над GET {base_url}/models.
 * ВХОД: имя DEEPSEEK_API_KEY, QWEN_API_KEY или XAI_API_KEY. Ключ берёт сервер.
 * ВЫХОД: { ok: true, models, source } или { ok: false, code }. Значения ключа нет.
 * Ключ уходит только на https-адрес пресета, только в Authorization, без редиректа.
 * Чужой адрес, http и частный адрес после DNS отсекаются до fetch.
 * Тело ошибки провайдера клиенту не отдаём. Журнал — короткие фразы через logSafe.
 */

import { API_KEY_ENV_PATTERN, LLM_PRESET_BASE_URL } from '@tinybots/schema'
import { z } from 'zod'
import { logSafe, rememberSecret } from '../redact.js'
import { readApiKey } from '../llm/secret.js'
import { ensureBaseUrl, modelsUrl, type Resolver } from '../llm/ssrf.js'

const bodySchema = z.strictObject({
  name: z.string(),
})

const CHECKABLE = {
  DEEPSEEK_API_KEY: LLM_PRESET_BASE_URL.deepseek,
  QWEN_API_KEY: LLM_PRESET_BASE_URL.qwen,
  XAI_API_KEY: LLM_PRESET_BASE_URL.xai,
} as const

type CheckName = keyof typeof CHECKABLE

export type CheckCode =
  | 'missing'
  | 'unsupported'
  | 'not_https'
  | 'redirect'
  | 'private'
  | 'unauthorized'
  | 'network'
  | 'timeout'
  | 'rate_limited'

export type SecretCheckReply = {
  status: 200 | 400 | 422
  body:
    | { ok: true; models: string[]; source: 'live' | 'fallback' }
    | { ok: false; code: CheckCode }
    | { ok: false; error: 'invalid' }
}

/** Ждём список моделей не дольше обычного «пара секунд», внутри вилки 5–8 с. */
export const CHECK_TIMEOUT_MS = 6_000

/** Шесть проверок одного имени в минуту. Седьмая не ходит в сеть и ключ не читает. */
const CHECK_WINDOW_MS = 60_000
const CHECK_MAX = 6

const MODEL_LIMIT = 64
const ID_LIMIT = 128
const BODY_LIMIT = 256 * 1024
const ID_PATTERN = /^[A-Za-z0-9._:/+-]+$/

export type CheckDeps = {
  env?: NodeJS.ProcessEnv
  fetchImpl?: typeof fetch
  lookup?: Resolver
  now?: () => number
  /** Только тест. Чужой адрес до ключа не доходит. Боевой путь поле не задаёт. */
  baseUrl?: string
  timeoutMs?: number
}

const hits = new Map<string, number[]>()

export function resetModelChecks(): void {
  hits.clear()
}

function allow(name: string, now: number): boolean {
  const fresh = (hits.get(name) ?? []).filter((at) => now - at < CHECK_WINDOW_MS)
  if (fresh.length >= CHECK_MAX) {
    hits.set(name, fresh)
    return false
  }
  fresh.push(now)
  hits.set(name, fresh)
  return true
}

function fail(status: 200 | 400, code: CheckCode): SecretCheckReply {
  return { status, body: { ok: false, code } }
}

function presetOf(name: string): CheckName | null {
  if (name === 'DEEPSEEK_API_KEY' || name === 'QWEN_API_KEY' || name === 'XAI_API_KEY') {
    return name
  }
  return null
}

function samePreset(name: CheckName, base: string): boolean {
  try {
    const left = new URL(base)
    const right = new URL(CHECKABLE[name])
    const path = (value: string) => value.replace(/\/$/, '')
    return left.protocol === right.protocol && left.host === right.host && path(left.pathname) === path(right.pathname)
  } catch {
    return false
  }
}

function classifyInspect(reason: string): CheckCode {
  if (reason.includes('https') || reason.includes('http')) {
    return 'not_https'
  }
  if (
    reason.includes('не публич')
    || reason.includes('частн')
    || reason.includes('loopback')
    || reason.includes('числовая')
  ) {
    return 'private'
  }
  return 'network'
}

function classifyResolve(reason: string): CheckCode {
  if (reason.includes('частн') || reason.includes('loopback')) {
    return 'private'
  }
  return 'network'
}

function errorName(error: unknown): string {
  if (!error || typeof error !== 'object' || !('name' in error)) {
    return ''
  }
  const name = (error as { name?: unknown }).name
  return typeof name === 'string' ? name : ''
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return ''
}

function isTimeout(error: unknown): boolean {
  const name = errorName(error)
  if (name === 'TimeoutError' || name === 'AbortError') {
    return true
  }
  if (error && typeof error === 'object' && 'cause' in error) {
    return isTimeout((error as { cause?: unknown }).cause)
  }
  return false
}

function isRedirect(error: unknown): boolean {
  return /redirect/i.test(`${errorName(error)} ${errorMessage(error)}`)
}

function rowsOf(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) {
    return payload
  }
  if (!payload || typeof payload !== 'object') {
    return null
  }
  const record = payload as { data?: unknown; models?: unknown }
  if (Array.isArray(record.data)) {
    return record.data
  }
  if (Array.isArray(record.models)) {
    return record.models
  }
  return null
}

function idOf(row: unknown): string {
  if (typeof row === 'string') {
    return row
  }
  if (!row || typeof row !== 'object' || !('id' in row)) {
    return ''
  }
  const id = (row as { id?: unknown }).id
  return typeof id === 'string' ? id : ''
}

/** В ответ попадают только короткие id. Ключ, даже если провайдер его вернул, отбрасываем. */
function acceptId(id: string, key: string): boolean {
  if (id.length < 1 || id.length > ID_LIMIT || !ID_PATTERN.test(id)) {
    return false
  }
  if (key.length >= 4 && id.includes(key)) {
    return false
  }
  return true
}

function readModels(payload: unknown, key: string): string[] | null {
  const rows = rowsOf(payload)
  if (!rows) {
    return null
  }
  const models: string[] = []
  for (const row of rows) {
    const id = idOf(row)
    if (!acceptId(id, key)) {
      continue
    }
    models.push(id)
    if (models.length >= MODEL_LIMIT) {
      break
    }
  }
  return models
}

/** Читаем поток и обрываем, как только набралось больше 256 КиБ. Content-Length для этого не нужен. */
async function readBody(response: Response): Promise<string | null> {
  const declared = response.headers.get('content-length')
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > BODY_LIMIT) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const reader = response.body?.getReader()
  if (!reader) {
    return ''
  }
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const step = await reader.read()
      if (step.done) {
        break
      }
      const chunk = Buffer.from(step.value)
      total += chunk.length
      if (total > BODY_LIMIT) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(chunk)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function checkSecret(payload: unknown, deps: CheckDeps = {}): Promise<SecretCheckReply> {
  const parsed = bodySchema.safeParse(payload)
  if (!parsed.success) {
    return { status: 422, body: { ok: false, error: 'invalid' } }
  }
  const name = parsed.data.name
  const preset = presetOf(name)
  if (!preset || !API_KEY_ENV_PATTERN.test(name)) {
    return fail(400, 'unsupported')
  }
  const now = deps.now?.() ?? Date.now()
  if (!allow(name, now)) {
    logSafe('check: лимит частоты')
    return fail(200, 'rate_limited')
  }
  const base = deps.baseUrl ?? CHECKABLE[preset]
  let parsedUrl: URL
  try {
    parsedUrl = new URL(base)
  } catch {
    logSafe('check: адрес не разобран')
    return fail(200, 'network')
  }
  if (parsedUrl.protocol !== 'https:') {
    logSafe('check: не https')
    return fail(200, 'not_https')
  }
  if (!samePreset(preset, base)) {
    logSafe('check: чужой адрес')
    return fail(400, 'unsupported')
  }
  const allowed = await ensureBaseUrl(base, deps.lookup)
  if (!allowed.ok) {
    const code = classifyInspect(allowed.reason) === 'private' || classifyResolve(allowed.reason) === 'private'
      ? 'private'
      : classifyInspect(allowed.reason)
    logSafe(`check: ${code}`)
    return fail(200, code === 'not_https' || code === 'private' || code === 'network' ? code : 'network')
  }
  if (allowed.inspected.loopback) {
    logSafe('check: private')
    return fail(200, 'private')
  }
  const endpoint = modelsUrl(base)
  if (!samePreset(preset, base) || new URL(endpoint).host !== parsedUrl.host) {
    logSafe('check: чужой адрес')
    return fail(400, 'unsupported')
  }
  const endpointCheck = await ensureBaseUrl(endpoint, deps.lookup)
  if (!endpointCheck.ok || endpointCheck.inspected.loopback) {
    logSafe('check: private')
    return fail(200, 'private')
  }
  const key = await readApiKey(name, deps.env ?? process.env)
  if (!key.ok) {
    return fail(200, 'missing')
  }
  rememberSecret(key.value)
  const fetchImpl = deps.fetchImpl ?? fetch
  const timeoutMs = deps.timeoutMs ?? CHECK_TIMEOUT_MS
  let response: Response
  try {
    response = await fetchImpl(endpoint, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${key.value}` },
    })
  } catch (error) {
    if (isTimeout(error)) {
      logSafe('check: таймаут')
      return fail(200, 'timeout')
    }
    if (isRedirect(error)) {
      logSafe('check: редирект')
      return fail(200, 'redirect')
    }
    logSafe('check: сеть')
    return fail(200, 'network')
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined)
    logSafe('check: редирект')
    return fail(200, 'redirect')
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => undefined)
    logSafe('check: 401')
    return fail(200, 'unauthorized')
  }
  if (response.status === 429) {
    await response.body?.cancel().catch(() => undefined)
    logSafe('check: 429')
    return fail(200, 'rate_limited')
  }
  if (response.status < 200 || response.status >= 300) {
    await response.body?.cancel().catch(() => undefined)
    logSafe('check: сеть')
    return fail(200, 'network')
  }
  let text: string | null
  try {
    text = await readBody(response)
  } catch (error) {
    if (isTimeout(error)) {
      logSafe('check: таймаут')
      return fail(200, 'timeout')
    }
    logSafe('check: сеть')
    return fail(200, 'network')
  }
  if (text === null) {
    logSafe('check: список пустой')
    return { status: 200, body: { ok: true, models: [], source: 'fallback' } }
  }
  let parsedBody: unknown
  try {
    parsedBody = JSON.parse(text) as unknown
  } catch {
    logSafe('check: список пустой')
    return { status: 200, body: { ok: true, models: [], source: 'fallback' } }
  }
  const models = readModels(parsedBody, key.value)
  if (!models || models.length === 0) {
    logSafe('check: список пустой')
    return { status: 200, body: { ok: true, models: [], source: 'fallback' } }
  }
  logSafe('check: список получен')
  return { status: 200, body: { ok: true, models, source: 'live' } }
}
