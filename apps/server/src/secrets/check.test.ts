/**
 * FILE: apps/server/src/secrets/check.test.ts
 * НАЗНАЧЕНИЕ: этап 1 POST /api/secrets/check. Сеть не трогаем, значение ключа не отдаём.
 */

import http from 'node:http'
import { afterEach, expect, test, vi } from 'vitest'
import { BIND_HOST } from '../bind.js'
import { resetOsSecretCache, useOsSecretReader } from '../llm/os-secret.js'
import { startServer, type RunningServer } from '../server.js'
import { checkSecret } from './check.js'

afterEach(() => {
  useOsSecretReader(null)
  resetOsSecretCache()
  vi.restoreAllMocks()
})

test('сохранённый ключ отвечает ok и не попадает в ответ', async () => {
  const planted = 'sk-planted-secret-value'
  const logs: unknown[] = []
  vi.spyOn(console, 'info').mockImplementation((...args) => { logs.push(args) })
  vi.spyOn(console, 'error').mockImplementation((...args) => { logs.push(args) })
  vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args) })
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('сеть не нужна'))
  useOsSecretReader(async (name) => (name === 'DEEPSEEK_API_KEY' ? planted : null))
  const saved = await checkSecret({ name: 'DEEPSEEK_API_KEY' }, {})
  expect(saved).toEqual({ status: 200, body: { ok: true } })
  expect(JSON.stringify(saved)).not.toContain(planted)
  expect(JSON.stringify(logs)).not.toContain(planted)
  expect(fetchSpy).not.toHaveBeenCalled()
  const missing = await checkSecret({ name: 'QWEN_API_KEY' }, {})
  expect(missing).toEqual({ status: 200, body: { ok: false, code: 'missing' } })
  const fromEnv = await checkSecret({ name: 'XAI_API_KEY' }, { XAI_API_KEY: planted })
  expect(fromEnv.body).toEqual({ ok: true })
  expect(JSON.stringify(fromEnv)).not.toContain(planted)
})

test('лишнее поле и чужое имя не эхоят значение', async () => {
  const bad = await checkSecret({ name: 'DEEPSEEK_API_KEY', value: 'sk-should-not-echo' })
  expect(bad.status).toBe(422)
  expect(JSON.stringify(bad)).not.toContain('sk-should-not-echo')
  const odd = await checkSecret({ name: 'not a key' })
  expect(odd).toEqual({ status: 400, body: { ok: false, code: 'unsupported' } })
  expect(JSON.stringify(odd)).not.toContain('not a key')
})

test('посторонняя переменная *_API_KEY — 400', async () => {
  const planted = 'sk-foreign-should-stay-out'
  const reply = await checkSecret({ name: 'FOO_API_KEY' }, { FOO_API_KEY: planted })
  expect(reply).toEqual({ status: 400, body: { ok: false, code: 'unsupported' } })
  expect(JSON.stringify(reply)).not.toContain('FOO_API_KEY')
  expect(JSON.stringify(reply)).not.toContain(planted)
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
