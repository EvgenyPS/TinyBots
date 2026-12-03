/**
 * FILE: apps/server/src/git/github.test.ts
 * НАЗНАЧЕНИЕ: D1 и G3–G4. GitHub только мок, токен не уходит в ответ и в журнал.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { loadDotEnv } from '../env.js'
import { logSafe } from '../redact.js'
import { DOWN_WARNING, judgeScopes, loadGitSummary, MISSING_WARNING, readCommitCi, UNKNOWN_WARNING, WRITE_WARNING } from './github.js'

const TOKEN = 'tb-readonly-sentinel'
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function response(status: number, body: unknown, scopes: string | null): Response {
  const headers = new Headers()
  if (scopes !== null) {
    headers.set('x-oauth-scopes', scopes)
  }
  return new Response(JSON.stringify(body), { status, headers })
}

test('G3: scope с записью не стартует вкладку, чтение стартует', () => {
  expect(judgeScopes('repo', {})).toBe('write')
  expect(judgeScopes('repo:status, public_repo', {})).toBe('write')
  expect(judgeScopes('write:packages', {})).toBe('write')
  expect(judgeScopes('repo:status', {})).toBe('write')
  expect(judgeScopes('read:org', {})).toBe('read')
  expect(judgeScopes('', {})).toBe('read')
  expect(judgeScopes(null, {})).toBe('unknown')
  expect(judgeScopes(null, { permissions: { contents: 'write', metadata: 'read' } })).toBe('write')
  expect(judgeScopes(null, { permissions: { contents: 'read', metadata: 'read' } })).toBe('read')
})

test('D1 и G3: мок GitHub отдаёт коммиты, diffstat, PR и CI без токена', async () => {
  const sha = 'abc1234abc1234abc1234abc1234abc1234abc12'
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    const href = String(url)
    expect(href.includes(TOKEN)).toBe(false)
    if (href.endsWith('/user')) {
      return response(200, { login: 'demo-reader' }, 'read:org')
    }
    if (href.includes('/commits?')) {
      return response(200, [{
        sha,
        commit: { message: `Превью пресетов\n\nне для экрана ${TOKEN}`, author: { name: 'Бит', date: '2026-11-19T09:15:00Z' } },
      }], null)
    }
    if (href.endsWith(`/commits/${sha}`)) {
      return response(200, {
        sha,
        stats: { additions: 18, deletions: 6 },
        files: [{ filename: 'src/app.txt', additions: 18, deletions: 6, patch: TOKEN }],
      }, null)
    }
    if (href.endsWith('/status')) {
      return response(200, { state: 'success', statuses: [{ context: 'build', state: 'success' }] }, null)
    }
    if (href.includes('/pulls?')) {
      return response(200, [{ number: 3, title: 'Превью', state: 'open', html_url: 'https://example.invalid/demo/pull/3' }], null)
    }
    return response(404, {}, null)
  })
  const summary = await loadGitSummary({
    token: TOKEN,
    repo: 'example/demo-game',
    apiBase: 'https://api.github.com',
    fetchImpl: fetchImpl as typeof fetch,
  })
  expect(summary.started).toBe(true)
  expect(summary.warning).toBeNull()
  expect(summary.commits[0]).toMatchObject({ message: 'Превью пресетов', author: 'Бит' })
  expect(summary.diffstat).toMatchObject({ additions: 18, deletions: 6, files: 1 })
  expect(summary.pulls[0]?.number).toBe(3)
  expect(summary.ci[0]).toEqual({ name: 'build', state: 'success' })
  expect(JSON.stringify(summary).includes(TOKEN)).toBe(false)
  const write = await loadGitSummary({
    token: TOKEN,
    repo: 'example/demo-game',
    apiBase: 'https://api.github.com',
    fetchImpl: (async () => response(200, { login: 'demo' }, 'repo')) as typeof fetch,
  })
  expect(write.started).toBe(false)
  expect(write.warning).toBe(WRITE_WARNING)
  expect(write.commits).toEqual([])
  const missing = await loadGitSummary({
    token: '',
    repo: 'example/demo-game',
    apiBase: 'https://api.github.com',
    fetchImpl: fetchImpl as typeof fetch,
  })
  expect(missing.warning).toBe(MISSING_WARNING)
  expect(missing.started).toBe(false)
})

test('неподтверждённые права и обрыв сети не стартуют вкладку', async () => {
  const unknown = await loadGitSummary({
    token: TOKEN,
    repo: 'example/demo-game',
    apiBase: 'https://api.github.com',
    fetchImpl: (async () => response(200, { login: 'demo' }, null)) as typeof fetch,
  })
  expect(unknown.warning).toBe(UNKNOWN_WARNING)
  const down = await loadGitSummary({
    token: TOKEN,
    repo: 'example/demo-game',
    apiBase: 'https://api.github.com',
    fetchImpl: (async () => {
      throw new Error(`сеть ${TOKEN}`)
    }) as typeof fetch,
  })
  expect(down.warning).toBe(DOWN_WARNING)
  expect(JSON.stringify(down).includes(TOKEN)).toBe(false)
})

test('G4: токен и строка .env не попадают в журнал', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tinybots-env-'))
  dirs.push(dir)
  const file = path.join(dir, '.env')
  const canary = 'canary-env-should-stay-out'
  writeFileSync(file, `GITHUB_TOKEN=${TOKEN}\nTINYBOTS_CANARY=${canary}\n`)
  const previous = process.env.GITHUB_TOKEN
  delete process.env.GITHUB_TOKEN
  const lines: string[] = []
  const original = console.info
  console.info = (...args: unknown[]) => {
    lines.push(args.map((item) => String(item)).join(' '))
  }
  try {
    loadDotEnv(file)
    logSafe(`проверка ${TOKEN} и ${canary} и GITHUB_TOKEN=${TOKEN}`)
  } finally {
    console.info = original
    delete process.env.TINYBOTS_CANARY
    if (previous === undefined) {
      delete process.env.GITHUB_TOKEN
    } else {
      process.env.GITHUB_TOKEN = previous
    }
  }
  const joined = lines.join('\n')
  expect(joined.includes(TOKEN)).toBe(false)
  expect(joined.includes(canary)).toBe(false)
  expect(joined.includes('[secret]')).toBe(true)
})

const SHA = 'a'.repeat(40)

function ciFetch(plan: {
  user?: number
  scopes?: string | null
  runs?: unknown
  statuses?: unknown
  checksStatus?: number
  commit?: number
  throwOn?: string
}): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    const text = String(url)
    expect(init?.method ?? 'GET').toBe('GET')
    expect(init?.redirect).toBe('error')
    expect(init?.body).toBeUndefined()
    if (plan.throwOn && text.includes(plan.throwOn)) {
      throw new Error('network')
    }
    if (text.endsWith('/user')) {
      const headers = new Headers()
      if (plan.scopes) {
        headers.set('x-oauth-scopes', plan.scopes)
      }
      return new Response('{}', { status: plan.user ?? 200, headers })
    }
    if (text.includes('/check-runs')) {
      return new Response(JSON.stringify({ check_runs: plan.runs ?? [] }), { status: plan.checksStatus ?? 200 })
    }
    if (text.endsWith('/status')) {
      return new Response(JSON.stringify({ statuses: plan.statuses ?? [] }), { status: 200 })
    }
    if (/\/commits\/[0-9a-f]{7,64}$/i.test(text)) {
      return new Response('{}', { status: plan.commit ?? 200 })
    }
    return new Response('no', { status: 404 })
  }) as typeof fetch
}

test('CI зелёный, красный, нет токена, 401, таймаут, токен не в ответе', async () => {
  const logs: string[] = []
  const original = console.info
  console.info = (line: unknown) => {
    logs.push(String(line))
  }
  try {
    const green = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: ciFetch({ scopes: 'read:org', runs: [{ name: 'build', status: 'completed', conclusion: 'success' }] }),
    })
    expect(green).toEqual({ status: 'passed', detail: 'проверки прошли' })
    const red = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: ciFetch({ scopes: 'read:org', runs: [{ name: 'build', status: 'completed', conclusion: 'failure' }] }),
    })
    expect(red).toEqual({ status: 'failed', detail: 'упала: build' })
    let called = 0
    const empty = await readCommitCi({
      token: '',
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: (async () => {
        called += 1
        return new Response('{}', { status: 200 })
      }) as typeof fetch,
    })
    expect(empty).toEqual({ status: 'unknown', detail: 'CI нет данных' })
    expect(called).toBe(0)
    const denied = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: ciFetch({ user: 401 }),
    })
    expect(denied).toEqual({ status: 'unknown', detail: 'CI нет данных' })
    const write = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: ciFetch({ scopes: 'repo' }),
    })
    expect(write).toEqual({ status: 'unknown', detail: 'не проверялся' })
    let clock = 0
    const pending = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      now: () => clock,
      sleep: async () => {
        clock = 60_000
      },
      fetchImpl: ciFetch({ scopes: 'read:org', runs: [{ name: 'build', status: 'queued', conclusion: '' }] }),
    })
    expect(pending).toEqual({ status: 'unknown', detail: 'не проверялся' })
    const leaked = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: ciFetch({
        scopes: 'read:org',
        runs: [{ name: TOKEN, status: 'completed', conclusion: 'failure' }],
      }),
    })
    expect(JSON.stringify(leaked).includes(TOKEN)).toBe(false)
    const down = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: ciFetch({ throwOn: '/user' }),
    })
    expect(down).toEqual({ status: 'unknown', detail: 'CI нет данных' })
    let checks = 0
    const probe = ciFetch({ scopes: 'read:org', commit: 404 })
    const missing = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: (async (url: string | URL, init?: RequestInit) => {
        const text = String(url)
        if (text.includes('/check-runs') || text.endsWith('/status')) {
          checks += 1
        }
        return probe(url, init)
      }) as typeof fetch,
    })
    expect(missing).toEqual({ status: 'unknown', detail: 'CI: коммит не запушен' })
    expect(checks).toBe(0)
    let refused = 0
    const refuse = (async () => {
      refused += 1
      return new Response('no', { status: 200 })
    }) as typeof fetch
    const badBase = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'https://evil.example',
      fetchImpl: refuse,
    })
    const httpBase = await readCommitCi({
      token: TOKEN,
      repo: 'acme/demo',
      sha: SHA,
      apiBase: 'http://api.github.com',
      fetchImpl: refuse,
    })
    const dotted = await readCommitCi({
      token: TOKEN,
      repo: 'acme/..',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: refuse,
    })
    const parent = await readCommitCi({
      token: TOKEN,
      repo: '../demo',
      sha: SHA,
      apiBase: 'https://api.github.com',
      fetchImpl: refuse,
    })
    expect(badBase).toEqual({ status: 'unknown', detail: 'CI нет данных' })
    expect(httpBase).toEqual({ status: 'unknown', detail: 'CI нет данных' })
    expect(dotted).toEqual({ status: 'unknown', detail: 'CI нет данных' })
    expect(parent).toEqual({ status: 'unknown', detail: 'CI нет данных' })
    expect(refused).toBe(0)
  } finally {
    console.info = original
  }
  expect(logs.join('\n').includes(TOKEN)).toBe(false)
})
