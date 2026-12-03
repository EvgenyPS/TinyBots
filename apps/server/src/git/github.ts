/**
 * FILE: apps/server/src/git/github.ts
 * НАЗНАЧЕНИЕ: прочитать коммиты, diffstat, PR и CI через GitHub API.
 * ВХОД: токен только для чтения, owner/name и fetch (в тестах — мок).
 * ВЫХОД: агрегаты без токена. Токен с записью или неподтверждённые права — вкладка не стартует.
 * Octokit не берём: хватает fetch, мок подменяется в тесте, в бандл фронта клиент не попадает.
 */

import { logSafe, rememberSecret, redact } from '../redact.js'
import { CI_POLL_ATTEMPTS, CI_POLL_INTERVAL_MS, CI_POLL_TIMEOUT_MS } from '../tools/limits.js'

// repo:status — это запись статусов коммита, не чтение. Пустой заголовок и read:* остаются чтением.
const READ_SCOPE = /^read:[a-z0-9_]+$/
const WRITE_SCOPE = /^(repo|repo:status|public_repo|workflow|gist|delete_repo|project|codespace|user)$/

export type GitCommit = { sha: string; message: string; author: string; at: string }
export type GitRow = { path: string; additions: number; deletions: number }
export type GitPull = { number: number; title: string; state: string; url: string }
export type GitCheck = { name: string; state: string }

export type GitSummary = {
  ok: true
  started: boolean
  hidden: boolean
  warning: string | null
  repo: string | null
  commits: GitCommit[]
  diffstat: { files: number; additions: number; deletions: number; rows: GitRow[] }
  pulls: GitPull[]
  ci: GitCheck[]
}

export const WRITE_WARNING = 'Токен GitHub с правами записи. Вкладка Git не стартует.'
export const MISSING_WARNING = 'Токена GitHub нет. Вкладка Git не стартует.'
export const UNKNOWN_WARNING = 'Не удалось подтвердить, что токен GitHub только для чтения. Вкладка Git не стартует.'
export const DOWN_WARNING = 'GitHub не ответил. Вкладка Git не стартует.'

function emptyDiff(): GitSummary['diffstat'] {
  return { files: 0, additions: 0, deletions: 0, rows: [] }
}

export function emptyGit(warning: string | null, repo: string | null = null): GitSummary {
  return {
    ok: true,
    started: false,
    hidden: false,
    warning,
    repo,
    commits: [],
    diffstat: emptyDiff(),
    pulls: [],
    ci: [],
  }
}

type FetchLike = typeof fetch

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return value as Record<string, unknown>
}

function scopeIsWrite(scope: string): boolean {
  const name = scope.trim().toLowerCase()
  if (name.length === 0) {
    return false
  }
  if (name.startsWith('write:') || name.startsWith('admin:') || name.startsWith('delete:')) {
    return true
  }
  return WRITE_SCOPE.test(name)
}

function scopeIsRead(scope: string): boolean {
  return READ_SCOPE.test(scope.trim().toLowerCase())
}

function permissionsWrite(body: unknown): boolean | null {
  const record = asRecord(body)
  const permissions = record ? asRecord(record.permissions) : null
  if (!permissions) {
    return null
  }
  const values = Object.values(permissions)
  if (values.length === 0) {
    return null
  }
  let sawRead = false
  for (const value of values) {
    if (value === 'write' || value === 'admin') {
      return true
    }
    if (value === 'read') {
      sawRead = true
    }
  }
  return sawRead ? false : null
}

/**
 * Классический токен: заголовок X-OAuth-Scopes.
 * Пустой заголовок — токен без scope, публичное чтение.
 * Нет заголовка — права неизвестны, пока тело не скажет permissions из одних read.
 */
export function judgeScopes(header: string | null, body: unknown): 'read' | 'write' | 'unknown' {
  if (header !== null) {
    const scopes = header.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
    if (scopes.some(scopeIsWrite)) {
      return 'write'
    }
    if (scopes.length === 0 || scopes.every(scopeIsRead)) {
      return 'read'
    }
    return 'unknown'
  }
  const permissions = permissionsWrite(body)
  if (permissions === true) {
    return 'write'
  }
  if (permissions === false) {
    return 'read'
  }
  return 'unknown'
}

function firstLine(value: unknown): string {
  if (typeof value !== 'string') {
    return ''
  }
  return value.split(/\r?\n/)[0]?.trim().slice(0, 200) ?? ''
}

function textField(value: unknown, max = 200): string {
  if (typeof value !== 'string') {
    return ''
  }
  return value.trim().slice(0, max)
}

function numberField(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text()
  if (text.trim().length === 0) {
    return null
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

const REPO_SEGMENT = /^[A-Za-z0-9_.-]+$/

/** owner/name без `..` и без лишних сегментов. Иначе токен на чужой путь не уходит. */
export function githubRepo(repo: string): string | null {
  const parts = repo.split('/')
  if (parts.length !== 2) {
    return null
  }
  const [owner, name] = parts
  if (!owner || !name || !REPO_SEGMENT.test(owner) || !REPO_SEGMENT.test(name)) {
    return null
  }
  if (owner.includes('..') || name.includes('..') || owner === '.' || name === '.') {
    return null
  }
  return `${owner}/${name}`
}

/** Только https://api.github.com. Чужой хост и http токен не получают. */
export function githubApiBase(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.hostname !== 'api.github.com') {
    return null
  }
  if (url.username.length > 0 || url.password.length > 0) {
    return null
  }
  if (url.pathname !== '' && url.pathname !== '/') {
    return null
  }
  return 'https://api.github.com'
}

async function githubGet(fetchImpl: FetchLike, url: string, token: string): Promise<{ status: number; header: string | null; body: unknown }> {
  const res = await fetchImpl(url, {
    redirect: 'error',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'tinybots',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(4000),
  })
  const body = await readJson(res)
  return { status: res.status, header: res.headers.get('x-oauth-scopes'), body }
}

function parseCommits(body: unknown): GitCommit[] {
  if (!Array.isArray(body)) {
    return []
  }
  const commits: GitCommit[] = []
  for (const item of body) {
    const row = asRecord(item)
    const commit = row ? asRecord(row.commit) : null
    const author = commit ? asRecord(commit.author) : null
    const sha = textField(row?.sha, 64)
    const message = firstLine(commit?.message)
    if (sha.length < 7 || message.length === 0) {
      continue
    }
    commits.push({
      sha,
      message,
      author: textField(author?.name, 80) || 'неизвестно',
      at: textField(author?.date, 40),
    })
    if (commits.length >= 8) {
      break
    }
  }
  return commits
}

function parseDiff(body: unknown): GitSummary['diffstat'] {
  const row = asRecord(body)
  const stats = row ? asRecord(row.stats) : null
  const files = Array.isArray(row?.files) ? row.files : []
  const rows: GitRow[] = []
  for (const item of files) {
    const file = asRecord(item)
    const filePath = textField(file?.filename, 200)
    if (filePath.length === 0) {
      continue
    }
    rows.push({
      path: filePath,
      additions: numberField(file?.additions),
      deletions: numberField(file?.deletions),
    })
    if (rows.length >= 20) {
      break
    }
  }
  return {
    files: rows.length,
    additions: numberField(stats?.additions),
    deletions: numberField(stats?.deletions),
    rows,
  }
}

function parsePulls(body: unknown): GitPull[] {
  if (!Array.isArray(body)) {
    return []
  }
  const pulls: GitPull[] = []
  for (const item of body) {
    const row = asRecord(item)
    const number = numberField(row?.number)
    const title = textField(row?.title)
    if (number <= 0 || title.length === 0) {
      continue
    }
    pulls.push({
      number,
      title,
      state: textField(row?.state, 40) || 'open',
      url: textField(row?.html_url, 300),
    })
    if (pulls.length >= 8) {
      break
    }
  }
  return pulls
}

function parseChecks(body: unknown): GitCheck[] {
  const row = asRecord(body)
  const statuses = row && Array.isArray(row.statuses) ? row.statuses : []
  const checks: GitCheck[] = []
  for (const item of statuses) {
    const status = asRecord(item)
    const name = textField(status?.context, 80)
    if (name.length === 0) {
      continue
    }
    checks.push({ name, state: textField(status?.state, 40) || 'pending' })
    if (checks.length >= 12) {
      break
    }
  }
  return checks
}

function seal(summary: GitSummary, token: string): GitSummary {
  if (token.length >= 8 && JSON.stringify(summary).includes(token)) {
    logSafe('git: ответ содержал секрет и был скрыт')
    return emptyGit(UNKNOWN_WARNING, summary.repo)
  }
  return summary
}

export type CommitCi = { status: 'passed' | 'failed' | 'unknown'; detail: string }

const FAIL_CONCLUSION = new Set(['failure', 'cancelled', 'timed_out', 'action_required', 'stale', 'startup_failure'])
const PASS_CONCLUSION = new Set(['success', 'neutral', 'skipped'])

function checkName(value: string): string | null {
  const name = value.trim().slice(0, 60)
  if (!/^[\w .:/+-]{1,60}$/.test(name)) {
    return null
  }
  return name
}

type CiPhase = 'pass' | 'fail' | 'pending'

function phaseOfRun(status: string, conclusion: string): CiPhase {
  if (status !== 'completed') {
    return 'pending'
  }
  if (PASS_CONCLUSION.has(conclusion)) {
    return 'pass'
  }
  if (conclusion.length === 0 || FAIL_CONCLUSION.has(conclusion)) {
    return conclusion.length === 0 ? 'pending' : 'fail'
  }
  return 'fail'
}

function runsFromBody(body: unknown): Array<{ name: string; phase: CiPhase }> {
  const row = asRecord(body)
  const runs = row && Array.isArray(row.check_runs) ? row.check_runs : []
  const out: Array<{ name: string; phase: CiPhase }> = []
  for (const item of runs) {
    const run = asRecord(item)
    const name = checkName(textField(run?.name, 80))
    if (!name) {
      continue
    }
    out.push({
      name,
      phase: phaseOfRun(textField(run?.status, 40), textField(run?.conclusion, 40)),
    })
    if (out.length >= 20) {
      break
    }
  }
  if (out.length > 0) {
    return out
  }
  const statuses = row && Array.isArray(row.statuses) ? row.statuses : []
  for (const item of statuses) {
    const status = asRecord(item)
    const name = checkName(textField(status?.context, 80))
    if (!name) {
      continue
    }
    const state = textField(status?.state, 40)
    const phase: CiPhase = state === 'success' ? 'pass' : state === 'pending' ? 'pending' : 'fail'
    out.push({ name, phase })
    if (out.length >= 20) {
      break
    }
  }
  return out
}

function verdictOf(runs: Array<{ name: string; phase: CiPhase }>): 'passed' | 'failed' | 'pending' | 'empty' {
  if (runs.length === 0) {
    return 'empty'
  }
  const failed = runs.filter((item) => item.phase === 'fail')
  if (failed.length > 0) {
    return 'failed'
  }
  if (runs.some((item) => item.phase === 'pending')) {
    return 'pending'
  }
  return 'passed'
}

function detailOf(status: CommitCi['status'], runs: Array<{ name: string; phase: CiPhase }>, token: string): string {
  let detail = 'CI нет данных'
  if (status === 'passed') {
    detail = 'проверки прошли'
  } else if (status === 'failed') {
    const names = runs.filter((item) => item.phase === 'fail').map((item) => item.name).slice(0, 4)
    detail = names.length > 0 ? `упала: ${names.join(', ')}` : 'упала: проверка'
  } else if (status === 'unknown') {
    detail = 'CI нет данных'
  }
  if (token.length >= 8 && detail.includes(token)) {
    return 'CI нет данных'
  }
  return redact(detail).slice(0, 200)
}

/**
 * Статусы и check-runs одного коммита. Только GET. Ветку не двигаем.
 * Нет токена, права не чтение, сеть, 401 или pending до таймаута — не зелёный.
 */
export async function readCommitCi(input: {
  token: string
  repo: string
  sha: string
  apiBase: string
  fetchImpl?: FetchLike
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}): Promise<CommitCi> {
  const token = input.token.trim()
  rememberSecret(token)
  const unknown = (detail: string): CommitCi => ({ status: 'unknown', detail })
  const repo = githubRepo(input.repo)
  const base = githubApiBase(input.apiBase)
  if (!repo || !base || !/^[0-9a-f]{7,64}$/i.test(input.sha)) {
    return unknown('CI нет данных')
  }
  if (token.length === 0) {
    return unknown('CI нет данных')
  }
  const fetchImpl = input.fetchImpl ?? fetch
  const sleep = input.sleep ?? ((ms: number) => new Promise((resolve) => {
    setTimeout(resolve, ms)
  }))
  const now = input.now ?? Date.now
  const root = `${base}/repos/${repo}`
  try {
    const probe = await githubGet(fetchImpl, `${base}/user`, token)
    if (probe.status === 401) {
      logSafe('git: ci 401')
      return unknown('CI нет данных')
    }
    if (probe.status < 200 || probe.status >= 300) {
      logSafe(`git: ci статус ${probe.status}`)
      return unknown('CI нет данных')
    }
    const rights = judgeScopes(probe.header, probe.body)
    if (rights !== 'read') {
      logSafe('git: ci права не чтение, проверки не читаем')
      return unknown('не проверялся')
    }
    const commit = await githubGet(fetchImpl, `${root}/commits/${input.sha}`, token)
    if (commit.status === 404) {
      logSafe('git: ci коммит не на GitHub, проверки не читаем')
      return unknown('CI: коммит не запушен')
    }
    if (commit.status === 401) {
      logSafe('git: ci 401')
      return unknown('CI нет данных')
    }
    if (commit.status < 200 || commit.status >= 300) {
      logSafe(`git: ci статус ${commit.status}`)
      return unknown('CI нет данных')
    }
    const started = now()
    for (let attempt = 1; attempt <= CI_POLL_ATTEMPTS; attempt += 1) {
      if (now() - started >= CI_POLL_TIMEOUT_MS) {
        break
      }
      const [checks, status] = await Promise.all([
        githubGet(fetchImpl, `${root}/commits/${input.sha}/check-runs`, token),
        githubGet(fetchImpl, `${root}/commits/${input.sha}/status`, token),
      ])
      if (checks.status === 401 || status.status === 401) {
        logSafe('git: ci 401')
        return unknown('CI нет данных')
      }
      if ((checks.status < 200 || checks.status >= 300) && (status.status < 200 || status.status >= 300)) {
        logSafe('git: ci не прочитался')
        return unknown('CI нет данных')
      }
      const runs = checks.status >= 200 && checks.status < 300 && runsFromBody(checks.body).length > 0
        ? runsFromBody(checks.body)
        : runsFromBody(status.body)
      const verdict = verdictOf(runs)
      if (verdict === 'failed') {
        return { status: 'failed', detail: detailOf('failed', runs, token) }
      }
      if (verdict === 'passed') {
        return { status: 'passed', detail: detailOf('passed', runs, token) }
      }
      if (attempt === CI_POLL_ATTEMPTS || now() + CI_POLL_INTERVAL_MS - started > CI_POLL_TIMEOUT_MS) {
        break
      }
      await sleep(CI_POLL_INTERVAL_MS)
    }
    logSafe('git: ci ещё не готов')
    return unknown('не проверялся')
  } catch {
    logSafe('git: ci сеть')
    return unknown('CI нет данных')
  }
}

export async function loadGitSummary(input: {
  token: string
  repo: string
  apiBase: string
  fetchImpl?: FetchLike
}): Promise<GitSummary> {
  const token = input.token.trim()
  rememberSecret(token)
  const repo = githubRepo(input.repo)
  if (!repo) {
    return emptyGit(null, null)
  }
  if (token.length === 0) {
    return emptyGit(MISSING_WARNING, repo)
  }
  const base = githubApiBase(input.apiBase)
  if (!base) {
    logSafe('git: адрес API отклонён')
    return emptyGit(DOWN_WARNING, repo)
  }
  const fetchImpl = input.fetchImpl ?? fetch
  const root = `${base}/repos/${repo}`
  try {
    const probe = await githubGet(fetchImpl, `${base}/user`, token)
    if (probe.status < 200 || probe.status >= 300) {
      logSafe(`git: проверка прав не прошла, статус ${probe.status}`)
      return emptyGit(DOWN_WARNING, input.repo)
    }
    const rights = judgeScopes(probe.header, probe.body)
    if (rights === 'write') {
      logSafe('git: токен с правами записи, вкладка не стартует')
      return emptyGit(WRITE_WARNING, input.repo)
    }
    if (rights !== 'read') {
      logSafe('git: права токена не подтверждены, вкладка не стартует')
      return emptyGit(UNKNOWN_WARNING, input.repo)
    }
    const commitsRes = await githubGet(fetchImpl, `${root}/commits?per_page=8`, token)
    const commits = parseCommits(commitsRes.body)
    const head = commits[0]?.sha
    let diffstat = emptyDiff()
    let ci: GitCheck[] = []
    if (head && /^[0-9a-f]{7,64}$/i.test(head)) {
      const detail = await githubGet(fetchImpl, `${root}/commits/${head}`, token)
      diffstat = parseDiff(detail.body)
      const status = await githubGet(fetchImpl, `${root}/commits/${head}/status`, token)
      ci = parseChecks(status.body)
    }
    const pullsRes = await githubGet(fetchImpl, `${root}/pulls?state=open&per_page=8`, token)
    logSafe('git: чтение репозитория завершено')
    return seal({
      ok: true,
      started: true,
      hidden: false,
      warning: null,
      repo: input.repo,
      commits,
      diffstat,
      pulls: parsePulls(pullsRes.body),
      ci,
    }, token)
  } catch (error) {
    logSafe(`git: ${error instanceof Error ? error.message : 'сбой'}`)
    return emptyGit(DOWN_WARNING, input.repo)
  }
}
