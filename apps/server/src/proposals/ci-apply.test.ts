/**
 * FILE: apps/server/src/proposals/ci-apply.test.ts
 * НАЗНАЧЕНИЕ: после git-apply читаем check-run. Ветку не пушим и apply не откатываем.
 * ВХОД: временный репозиторий и мок fetch. В сеть GitHub тест не ходит.
 * ВЫХОД: ci.passed / ci.failed / нет данных. Состояние applied сохраняется.
 */

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { applyProposal, createProposal } from './engine.js'
import { readProposal } from './store.js'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const TOKEN = `gh${'p_'}${'m'.repeat(24)}`
const NOW = new Date('2026-12-02T12:00:00.000Z')

function git(repo: string, args: string[]): string {
  const env = { ...process.env }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  return execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim()
}

async function repo(): Promise<{ project: string; data: string; head: string }> {
  const base = await mkdtemp(path.join(tmpdir(), 'tinybots-ci-'))
  dirs.push(base)
  const folder = path.join(base, 'repo')
  const data = path.join(base, 'data')
  await mkdir(folder, { recursive: true })
  await mkdir(data, { recursive: true })
  await writeFile(path.join(folder, 'note.txt'), 'old\n')
  git(folder, ['init', '-b', 'main'])
  git(folder, ['config', 'user.email', 't@t'])
  git(folder, ['config', 'user.name', 't'])
  git(folder, ['add', 'note.txt'])
  git(folder, ['commit', '-m', 'start'])
  const head = git(folder, ['rev-parse', 'HEAD'])
  return { project: await realpath(folder), data, head }
}

function mockCi(conclusion: 'success' | 'failure' | 'pending'): { fetchImpl: typeof fetch; urls: string[] } {
  const urls: string[] = []
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    urls.push(String(url))
    expect(init?.method ?? 'GET').toBe('GET')
    expect(init?.redirect).toBe('error')
    expect(init?.body).toBeUndefined()
    const auth = new Headers(init?.headers).get('authorization') ?? ''
    expect(auth).toBe(`Bearer ${TOKEN}`)
    const text = String(url)
    if (text.endsWith('/user')) {
      return new Response('{}', { status: 200, headers: { 'x-oauth-scopes': 'read:org' } })
    }
    if (text.includes('/check-runs')) {
      const run = conclusion === 'pending'
        ? { name: 'build', status: 'queued', conclusion: '' }
        : { name: 'build', status: 'completed', conclusion }
      return new Response(JSON.stringify({ check_runs: [run] }), { status: 200 })
    }
    return new Response(JSON.stringify({ statuses: [] }), { status: 200 })
  }) as typeof fetch
  return { fetchImpl, urls }
}

async function propose(project: string, data: string): Promise<string> {
  const made = await createProposal({
    projectReal: project,
    dataDir: data,
    dataReal: data,
    launcherCwd: project,
    configReal: null,
    respectGitignore: true,
    projectId: 'demo-keys',
    botId: 'nora',
    summary: 'правка',
    diff: '--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-old\n+new\n',
    now: NOW,
  })
  if (!made.ok) {
    throw new Error(made.error)
  }
  return made.id
}

test('зелёный CI отмечается, ветка и HEAD не двигаются', async () => {
  const { project, data, head } = await repo()
  const id = await propose(project, data)
  const row = readProposal(data, id)
  const ci = mockCi('success')
  const applied = await applyProposal({
    dataDir: data,
    projectReal: project,
    launcherCwd: project,
    id,
    patchSha: row?.patch_sha256 ?? '',
    now: NOW,
    by: 'owner',
    ci: { repo: 'acme/demo', token: TOKEN, apiBase: 'https://api.github.com', fetchImpl: ci.fetchImpl, sleep: async () => undefined },
  })
  expect(applied.ok).toBe(true)
  const saved = readProposal(data, id)
  expect(saved?.state).toBe('applied')
  expect(saved?.ci).toEqual({ status: 'passed', detail: 'проверки прошли' })
  expect(git(project, ['rev-parse', 'HEAD'])).toBe(head)
  expect(git(project, ['rev-parse', `refs/heads/tinybots/proposal-${id}`])).toBe(saved?.git?.commit)
  expect(await readFile(path.join(project, 'note.txt'), 'utf8')).toBe('old\n')
  expect(JSON.stringify(saved).includes(TOKEN)).toBe(false)
  expect(ci.urls.some((url) => url.includes('/check-runs'))).toBe(true)
  expect(ci.urls.some((url) => url.includes('git/refs'))).toBe(false)
})

test('красный CI остаётся applied и не откатывает ветку', async () => {
  const { project, data } = await repo()
  const id = await propose(project, data)
  const row = readProposal(data, id)
  const ci = mockCi('failure')
  const applied = await applyProposal({
    dataDir: data,
    projectReal: project,
    launcherCwd: project,
    id,
    patchSha: row?.patch_sha256 ?? '',
    now: NOW,
    by: 'owner',
    ci: { repo: 'acme/demo', token: TOKEN, apiBase: 'https://api.github.com', fetchImpl: ci.fetchImpl },
  })
  expect(applied.ok).toBe(true)
  const saved = readProposal(data, id)
  expect(saved?.state).toBe('applied')
  expect(saved?.ci).toEqual({ status: 'failed', detail: 'упала: build' })
  expect(git(project, ['rev-parse', '--verify', `refs/heads/tinybots/proposal-${id}`]).length).toBeGreaterThan(0)
  expect(JSON.stringify(saved).includes(TOKEN)).toBe(false)
})

test('нет токена и 401 не становятся зелёными и не пишут токен', async () => {
  const logs: string[] = []
  const original = console.info
  console.info = (line: unknown) => {
    logs.push(String(line))
  }
  try {
    const first = await repo()
    const id = await propose(first.project, first.data)
    const row = readProposal(first.data, id)
    let called = 0
    const applied = await applyProposal({
      dataDir: first.data,
      projectReal: first.project,
      launcherCwd: first.project,
      id,
      patchSha: row?.patch_sha256 ?? '',
      now: NOW,
      by: 'owner',
      ci: {
        repo: 'acme/demo',
        token: '',
        fetchImpl: (async () => {
          called += 1
          return new Response('{}', { status: 200 })
        }) as typeof fetch,
      },
    })
    expect(applied.ok).toBe(true)
    expect(called).toBe(0)
    expect(readProposal(first.data, id)?.ci).toEqual({ status: 'unknown', detail: 'CI нет данных' })
    expect(readProposal(first.data, id)?.state).toBe('applied')

    const second = await repo()
    const other = await propose(second.project, second.data)
    const otherRow = readProposal(second.data, other)
    const denied = await applyProposal({
      dataDir: second.data,
      projectReal: second.project,
      launcherCwd: second.project,
      id: other,
      patchSha: otherRow?.patch_sha256 ?? '',
      now: NOW,
      by: 'owner',
      ci: {
        repo: 'acme/demo',
        token: TOKEN,
        apiBase: 'https://api.github.com',
        fetchImpl: (async () => new Response(`no ${TOKEN}`, { status: 401 })) as typeof fetch,
      },
    })
    expect(denied.ok).toBe(true)
    const saved = readProposal(second.data, other)
    expect(saved?.state).toBe('applied')
    expect(saved?.ci).toEqual({ status: 'unknown', detail: 'CI нет данных' })
    expect(JSON.stringify(saved).includes(TOKEN)).toBe(false)
  } finally {
    console.info = original
  }
  expect(logs.join('\n').includes(TOKEN)).toBe(false)
})
