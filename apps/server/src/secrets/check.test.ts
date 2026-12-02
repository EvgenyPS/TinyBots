/**
 * FILE: apps/server/src/secrets/check.test.ts
 * НАЗНАЧЕНИЕ: этап 2 POST /api/secrets/check. Провайдер — мок, в сеть не ходим.
 * Ключ-маркер не должен попасть ни в ответ, ни в журнал.
 */

import http from 'node:http'
import { afterEach, expect, test, vi } from 'vitest'
import { BIND_HOST } from '../bind.js'
import { forgetSecrets } from '../redact.js'
import { resetOsSecretCache, useOsSecretReader } from '../llm/os-secret.js'
import { startServer, type RunningServer } from '../server.js'
import { CHECK_TIMEOUT_MS, checkSecret, resetModelChecks } from './check.js'

const MARKER = 'sk-marker-MUST-NOT-LEAK-0410'

afterEach(() => {
  useOsSecretReader(null)
  resetOsSecretCache()
  resetModelChecks()
  forgetSecrets()
  vi.restoreAllMocks()
})

function logsOf(): unknown[] {
  const logs: unknown[] = []
  vi.spyOn(console, 'info').mockImplementation((...args) => { logs.push(args) })
  vi.spyOn(console, 'error').mockImplementation((...args) => { logs.push(args) })
  vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args) })
  vi.spyOn(console, 'warn').mockImplementation((...args) => { logs.push(args) })
  return logs
}

function publicLookup() {
  return async () => ['1.1.1.1']
}

function modelsResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

test('таймаут проверки короче минуты и дольше пяти секунд', () => {
  expect(CHECK_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000)
  expect(CHECK_TIMEOUT_MS).toBeLessThanOrEqual(8_000)
})

test('успех: ключ только в Authorization, клиенту — id моделей', async () => {
  const logs = logsOf()
  let seenUrl = ''
  let seenAuth = ''
  let seenRedirect = ''
  const fetchSpy = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    seenUrl = String(url)
    seenAuth = String(new Headers(init?.headers).get('authorization'))
    seenRedirect = String(init?.redirect)
    const headers = new Headers(init?.headers)
    expect([...headers.keys()]).toEqual(['authorization'])
    expect(init?.method).toBe('GET')
    return modelsResponse({
      data: [
        { id: 'deepseek-flash' },
        { id: 'deepseek-v4-pro' },
        { id: 12 },
        { id: 'a'.repeat(200) },
        { id: MARKER },
        { id: 'bad id' },
      ],
    })
  })
  useOsSecretReader(async (name) => (name === 'DEEPSEEK_API_KEY' ? MARKER : null))
  const saved = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(saved).toEqual({
    status: 200,
    body: { ok: true, models: ['deepseek-flash', 'deepseek-v4-pro'], source: 'live' },
  })
  expect(seenUrl).toBe('https://api.deepseek.com/models')
  expect(seenAuth).toBe(`Bearer ${MARKER}`)
  expect(seenRedirect).toBe('error')
  expect(JSON.stringify(saved)).not.toContain(MARKER)
  expect(JSON.stringify(logs)).not.toContain(MARKER)
  expect(fetchSpy).toHaveBeenCalledOnce()
})

test('ключа нет — в сеть не ходим', async () => {
  const fetchSpy = vi.fn()
  const missing = await checkSecret({ name: 'QWEN_API_KEY' }, { env: {}, fetchImpl: fetchSpy, lookup: publicLookup() })
  expect(missing).toEqual({ status: 200, body: { ok: false, code: 'missing' } })
  expect(fetchSpy).not.toHaveBeenCalled()
  const fromEnv = await checkSecret({ name: 'XAI_API_KEY' }, {
    env: { XAI_API_KEY: MARKER },
    fetchImpl: async () => modelsResponse({ data: [{ id: 'grok-4.7' }] }),
    lookup: publicLookup(),
  })
  expect(fromEnv.body).toEqual({ ok: true, models: ['grok-4.7'], source: 'live' })
  expect(JSON.stringify(fromEnv)).not.toContain(MARKER)
})

test('лишнее поле и чужое имя не эхоят значение', async () => {
  const bad = await checkSecret({ name: 'DEEPSEEK_API_KEY', value: MARKER })
  expect(bad.status).toBe(422)
  expect(JSON.stringify(bad)).not.toContain(MARKER)
  const odd = await checkSecret({ name: 'not a key' })
  expect(odd).toEqual({ status: 400, body: { ok: false, code: 'unsupported' } })
  expect(JSON.stringify(odd)).not.toContain('not a key')
})

test('посторонняя переменная *_API_KEY — 400', async () => {
  const fetchSpy = vi.fn()
  const reply = await checkSecret({ name: 'FOO_API_KEY' }, { env: { FOO_API_KEY: MARKER }, fetchImpl: fetchSpy })
  expect(reply).toEqual({ status: 400, body: { ok: false, code: 'unsupported' } })
  expect(JSON.stringify(reply)).not.toContain('FOO_API_KEY')
  expect(JSON.stringify(reply)).not.toContain(MARKER)
  expect(fetchSpy).not.toHaveBeenCalled()
})

test('чужой base_url не получает ключ', async () => {
  const logs = logsOf()
  const fetchSpy = vi.fn()
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    baseUrl: 'https://evil.example/v1',
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(reply).toEqual({ status: 400, body: { ok: false, code: 'unsupported' } })
  expect(fetchSpy).not.toHaveBeenCalled()
  expect(JSON.stringify(reply)).not.toContain(MARKER)
  expect(JSON.stringify(logs)).not.toContain(MARKER)
})

test('приватный адрес после DNS — ключ не уходит', async () => {
  const logs = logsOf()
  const fetchSpy = vi.fn()
  useOsSecretReader(async () => MARKER)
  for (const address of ['10.0.0.1', '127.0.0.1', '169.254.169.254']) {
    resetModelChecks()
    const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
      env: {},
      fetchImpl: fetchSpy,
      lookup: async () => [address],
    })
    expect(reply.body).toEqual({ ok: false, code: 'private' })
  }
  expect(fetchSpy).not.toHaveBeenCalled()
  expect(JSON.stringify(logs)).not.toContain(MARKER)
})

test('http не уходит в сеть', async () => {
  const fetchSpy = vi.fn()
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    baseUrl: 'http://api.deepseek.com',
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(reply).toEqual({ status: 200, body: { ok: false, code: 'not_https' } })
  expect(fetchSpy).not.toHaveBeenCalled()
  expect(JSON.stringify(reply)).not.toContain(MARKER)
})

test('редирект не читаем и ключ не возвращаем', async () => {
  const logs = logsOf()
  const fetchSpy = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    expect(init?.redirect).toBe('error')
    return new Response(MARKER, { status: 302, headers: { location: 'https://evil.example/models' } })
  })
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'QWEN_API_KEY' }, {
    env: {},
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(reply).toEqual({ status: 200, body: { ok: false, code: 'redirect' } })
  expect(JSON.stringify(reply)).not.toContain(MARKER)
  expect(JSON.stringify(logs)).not.toContain(MARKER)
})

test('обрыв редиректа fetch тоже redirect', async () => {
  const fetchSpy = vi.fn(async () => {
    throw new TypeError('redirect mode is set to error')
  })
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'XAI_API_KEY' }, {
    env: { XAI_API_KEY: MARKER },
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(reply.body).toEqual({ ok: false, code: 'redirect' })
  expect(JSON.stringify(reply)).not.toContain(MARKER)
})

test('таймаут', async () => {
  const fetchSpy = vi.fn(async () => {
    const error = new Error('timed out')
    error.name = 'TimeoutError'
    throw error
  })
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
    timeoutMs: 6_000,
  })
  expect(reply).toEqual({ status: 200, body: { ok: false, code: 'timeout' } })
  expect(JSON.stringify(reply)).not.toContain(MARKER)
})

test('401 не пробрасывает тело провайдера', async () => {
  const logs = logsOf()
  const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ error: MARKER }), { status: 401 }))
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(reply).toEqual({ status: 200, body: { ok: false, code: 'unauthorized' } })
  expect(JSON.stringify(reply)).not.toContain(MARKER)
  expect(JSON.stringify(logs)).not.toContain(MARKER)
})

test('429 — rate_limited без тела', async () => {
  const logs = logsOf()
  const fetchSpy = vi.fn(async () => new Response(MARKER, { status: 429 }))
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(reply).toEqual({ status: 200, body: { ok: false, code: 'rate_limited' } })
  expect(JSON.stringify(reply)).not.toContain(MARKER)
  expect(JSON.stringify(logs)).not.toContain(MARKER)
})

test('сеть', async () => {
  const fetchSpy = vi.fn(async () => {
    throw new TypeError('fetch failed')
  })
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(reply).toEqual({ status: 200, body: { ok: false, code: 'network' } })
  expect(JSON.stringify(reply)).not.toContain(MARKER)
})

test('без content-length тело обрывается на 256 КиБ', async () => {
  let pulled = 0
  const chunk = 32 * 1024
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += chunk
      controller.enqueue(new Uint8Array(chunk))
      if (pulled >= 1024 * 1024) {
        controller.close()
      }
    },
  })
  const response = new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } })
  expect(response.headers.get('content-length')).toBeNull()
  const fetchSpy = vi.fn(async () => response)
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(reply).toEqual({ status: 200, body: { ok: true, models: [], source: 'fallback' } })
  expect(pulled).toBeGreaterThan(256 * 1024)
  // Поток может отдать ещё один кусок, пока cancel доходит до источника. Мегабайт целиком не читаем.
  expect(pulled).toBeLessThanOrEqual(256 * 1024 + chunk * 2)
  expect(JSON.stringify(reply)).not.toContain(MARKER)
})

test('ключ принят, списка нет — фолбэк без тела ошибки', async () => {
  const logs = logsOf()
  const fetchSpy = vi.fn(async () => modelsResponse({ error: { message: MARKER } }))
  useOsSecretReader(async () => MARKER)
  const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
  })
  expect(reply).toEqual({ status: 200, body: { ok: true, models: [], source: 'fallback' } })
  expect(JSON.stringify(reply)).not.toContain(MARKER)
  expect(JSON.stringify(logs)).not.toContain(MARKER)
})

test('шесть проверок проходят, седьмая не ходит в сеть', async () => {
  const fetchSpy = vi.fn(async () => modelsResponse({ data: [{ id: 'deepseek-flash' }] }))
  useOsSecretReader(async () => MARKER)
  const now = 1_700_000_000_000
  for (let n = 0; n < 6; n += 1) {
    const reply = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
      env: {},
      fetchImpl: fetchSpy,
      lookup: publicLookup(),
      now: () => now + n,
    })
    expect(reply.body).toMatchObject({ ok: true, source: 'live' })
  }
  const blocked = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {
    env: {},
    fetchImpl: fetchSpy,
    lookup: publicLookup(),
    now: () => now + 10,
  })
  expect(blocked).toEqual({ status: 200, body: { ok: false, code: 'rate_limited' } })
  expect(fetchSpy).toHaveBeenCalledTimes(6)
  expect(JSON.stringify(blocked)).not.toContain(MARKER)
})

test('POST /api/secrets/check без CSRF — 403', async () => {
  const server: RunningServer = await startServer({ port: 0, configPath: 'data/check-csrf/config.yaml' })
  try {
    const host = `${BIND_HOST}:${server.port}`
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: BIND_HOST,
          port: server.port,
          path: '/api/secrets/check',
          method: 'POST',
          headers: { Host: host, Origin: `http://${host}`, 'Content-Type': 'application/json' },
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode ?? 0))
        },
      )
      req.on('error', reject)
      req.end(JSON.stringify({ name: 'DEEPSEEK_API_KEY' }))
    })
    expect(status).toBe(403)
  } finally {
    await server.close()
  }
})
