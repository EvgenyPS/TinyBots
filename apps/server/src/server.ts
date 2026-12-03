/**
 * FILE: apps/server/src/server.ts
 * НАЗНАЧЕНИЕ: HTTP пульта на 127.0.0.1.
 * ВХОД: config.yaml (или демо-набор) и сборка apps/web/dist, если она есть.
 * ВЫХОД: /health, /api/bots, пульт, Git, дерево файлов, markdown и страница.
 * Чужой Host, Origin или чужой порт — 403. Запись — POST /api/setup, решения по мержу,
 * POST /api/chat и POST /api/brief/send: тот же requestAllowed, плюс непустой Origin и токен.
 * На всём /api Sec-Fetch-Site: только same-origin, none или отсутствие заголовка.
 * same-site и cross-site — 403 до сети, чтобы чужая страница не тратила ключ.
 * Нет заголовка Origin или он пустой — чтение пускает (так открывают страницу), запись нет.
 * Исключение: GET /api/setup/source читает диск и запускает git.
 * Токен обязателен до этого. Чужой Origin, строка null и чужой порт — 403.
 * Заголовка Origin у GET с той же страницы нет: браузер его не ставит, и это не чужой сайт.
 * Строка null — это не пустой заголовок. requestAllowed отклоняет её и на чтении, и на записи:
 * непрозрачный origin не разбирается как http://127.0.0.1.
 * Параллельные POST идут по одному. Любой другой не-GET отвечает 405.
 * / и /setup не отдаются во фрейме.
 * Битый конфиг не роняет процесс: API отдаёт файл, строку и причину.
 * GET /api/brief собирает бриф. Текста в ответе нет, если главный на паузе или не задан.
 * Решение по мержу пишется в outbox и не меняет статус, пока не вызван POST /api/sync/apply.
 */

import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import { serve, type HttpBindings, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import { logSafe, rememberSecret } from './redact.js'
import type { Server } from 'node:http'
import { BIND_HOST, DESKTOP_PORT } from './bind.js'
import { saveBotTools } from './config/bot-tools.js'
import { appendSetupProject, describeSetup, saveSetup } from './config/setup.js'
import { inspectSource } from './config/source-check.js'
import { newCsrfToken, tokensMatch } from './csrf.js'
import { FALLBACK_HTML } from './fallback-html.js'
import { briefStatus, loadBrief } from './briefs/load.js'
import { readProjectDoc, readProjectTree } from './files/index.js'
import { readGitSummary } from './git/index.js'
import { fetchSiteAllowedFor, isDesktopHostHeader, requestAllowed, TAURI_ORIGIN } from './guard.js'
import { sessionTokensMatch } from './session.js'
import { postBotChat, postBriefSend, readBotChat } from './llm/http.js'
import { loadLauncher, type LaunchOptions, type LauncherView } from './launcher/view.js'
import { postDecision, postSync } from './merge/http.js'
import { getProposals, postProposalApply, postProposalReject, postProposalRevert } from './proposals/http.js'
import { getSecrets, postSecret } from './secrets/api.js'
import { checkSecret } from './secrets/check.js'
import type { ConfigFailure } from './config/load.js'
import { recoverProposals } from './proposals/engine.js'
import { loadConfigAt, resolveDataDir, selectConfigRequest } from './config/load.js'
import { loadDesktopBots } from './desktop-data.js'
import { repoRoot } from './root.js'

export type RunningServer = {
  port: number
  address: string
  close: () => Promise<void>
}

export type AppOptions = LaunchOptions & {
  /** Порт, который процесс уже занял. Пока 0 — ни один Host не подходит. */
  boundPort?: { current: number }
  /** Только тест: маршрут, который бросает эту строку. В бою не задаётся. */
  testThrow?: string
  /**
   * Токен сессии десктопа. Есть строка — любой /api без неё отвечает 401.
   * Нет поля — браузерный режим и тесты, как раньше.
   */
  sessionToken?: string
  /** Host только 127.0.0.1:8787 и localhost:8787. Включает sidecar. */
  desktopHost?: boolean
  /**
   * Каталог данных окна. Задаёт оболочка аргументом --data-dir.
   * bots.json и прочие файлы конфига живут здесь, не в папке программы.
   */
  dataDir?: string
}

function hostFromContext(c: { req: { header: (name: string) => string | undefined }; env: HttpBindings }): string | undefined {
  return c.req.header('host') ?? c.env.incoming.headers.host
}

function publish(result: LauncherView | ConfigFailure): { body: LauncherView | ConfigFailure; status: 200 | 422 } {
  if (!result.ok) {
    return { body: result, status: 422 }
  }
  return { body: result, status: 200 }
}

const SETUP_BODY_LIMIT = 65_536

function isWrite(method: string, pathname: string): boolean {
  return method === 'POST' && (
    pathname === '/api/setup'
    || pathname === '/api/merge/decide'
    || pathname === '/api/sync/apply'
    || pathname === '/api/chat'
    || pathname === '/api/brief/send'
    || pathname === '/api/proposals/apply'
    || pathname === '/api/proposals/reject'
    ||     pathname === '/api/proposals/revert'
    || pathname === '/api/bots/tools'
    || pathname === '/api/secrets'
    || pathname === '/api/secrets/check'
    || pathname === '/api/setup/project'
  )
}

async function proposalPost(
  c: { req: { text: () => Promise<string>; header: (name: string) => string | undefined }; json: (body: unknown, status?: number) => Response; header: (name: string, value: string) => void },
  run: (payload: unknown) => Promise<{ body: Record<string, unknown>; status: number }>,
  csrfToken: string,
): Promise<Response> {
  c.header('Cache-Control', 'no-store')
  if (!tokensMatch(csrfToken, c.req.header('x-csrf-token'))) {
    return c.json({ error: 'csrf' }, 403)
  }
  const raw = await c.req.text()
  if (raw.length > SETUP_BODY_LIMIT) {
    return c.json({ error: 'too_large' }, 413)
  }
  let payload: unknown
  try {
    payload = JSON.parse(raw) as unknown
  } catch {
    return c.json({ error: 'json' }, 400)
  }
  const saved = await run(payload)
  return c.json(saved.body, saved.status)
}

function isSetupPath(pathname: string): boolean {
  return pathname === '/setup' || pathname === '/setup/' || pathname === '/api/setup' || pathname.startsWith('/api/setup/')
}

/**
 * Чтение пускает запрос без Origin и с пустым Origin: так открывают страницу.
 * Запись так нельзя: иначе порт Origin не с чем сверить.
 * Строка null — непрозрачный origin из четырёх букв. Её не пускает уже requestAllowed,
 * потому что это не адрес http(s) на loopback. Здесь она тоже не считается «есть Origin».
 */
function writeOriginPresent(origin: string | undefined): boolean {
  if (origin === undefined) {
    return false
  }
  const trimmed = origin.trim()
  return trimmed.length > 0 && trimmed.toLowerCase() !== 'null'
}

type QueuedReply = { status: number; body: Record<string, unknown> }

/** Очередь одного маршрута: второй POST ждёт, пока первый закончит запись. */
function queueWrites(): <T extends QueuedReply>(job: () => Promise<T>) => Promise<T> {
  let chain: Promise<void> = Promise.resolve()
  return (job) => {
    const run = chain.then(job, job)
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
}

/** Ответ без стека и без текста исключения: там бывают абсолютные пути. */
export function httpErrorBody(): { error: 'internal' } {
  return { error: 'internal' }
}

export function createApp(options?: AppOptions): Hono<{ Bindings: HttpBindings }> {
  const app = new Hono<{ Bindings: HttpBindings }>()
  app.onError((err, c) => {
    const name = err instanceof Error ? err.name : 'error'
    logSafe(`http: ${name}`)
    return c.json(httpErrorBody(), 500)
  })
  const root = options?.dataDir ?? repoRoot()
  const csrf = newCsrfToken()
  const boundPort = options?.boundPort ?? { current: 0 }
  const setupQueue = queueWrites()
  const botsFile = path.join(root, 'demo', 'bots.json')
  const desktopData = options?.dataDir
  const webDist = path.join(root, 'apps', 'web', 'dist')
  const indexFile = path.join(webDist, 'index.html')
  const hasWeb = existsSync(indexFile)

  const launcher = (): LauncherView | ConfigFailure => loadLauncher(root, options)

  app.use('*', async (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'no-referrer')
    const host = hostFromContext(c)
    const origin = c.req.header('origin')
    const pathname = new URL(c.req.url).pathname
    const desktop = options?.desktopHost === true
    const sessionToken = options?.sessionToken
    const allowed = (requestHost: string | undefined, requestOrigin: string | undefined): boolean => {
      if (desktop && !isDesktopHostHeader(requestHost)) {
        return false
      }
      return requestAllowed(requestHost, requestOrigin, boundPort.current)
    }
    if (pathname === '/' || isSetupPath(pathname)) {
      c.header('X-Frame-Options', 'DENY')
      c.header('Content-Security-Policy', "frame-ancestors 'none'")
    }
    // CORS только для точного origin окна. Звёздочку не ставим.
    if (origin === TAURI_ORIGIN && allowed(host, origin)) {
      c.header('Access-Control-Allow-Origin', TAURI_ORIGIN)
      c.header('Vary', 'Origin')
      c.header('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token, X-Tinybots-Session')
      c.header('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS')
    }
    if (c.req.method === 'OPTIONS') {
      if (origin === TAURI_ORIGIN && allowed(host, origin)) {
        return c.body(null, 204)
      }
      return c.json({ error: 'writes_not_ready' }, 405)
    }
    // До записи и до GitHub/модели: same-site с другого порта тот же 127.0.0.1 тоже 403.
    if ((pathname === '/api' || pathname.startsWith('/api/')) && !fetchSiteAllowedFor(c.req.header('sec-fetch-site'), origin)) {
      return c.json({ error: 'forbidden_host' }, 403)
    }
    const apiPath = pathname === '/api' || pathname.startsWith('/api/')
    const sessionOk = (): boolean => {
      if (sessionToken === undefined || !apiPath) {
        return true
      }
      return sessionTokensMatch(sessionToken, c.req.header('x-tinybots-session'))
    }
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      if (!isWrite(c.req.method, pathname)) {
        return c.json({ error: 'writes_not_ready' }, 405)
      }
      // Порт проверяет тот же requestAllowed, что и чтение. Без Origin запись не пускаем.
      if (!writeOriginPresent(origin) || !allowed(host, origin)) {
        return c.json({ error: 'forbidden_host' }, 403)
      }
      if (!sessionOk()) {
        return c.json({ error: 'unauthorized' }, 401)
      }
      await next()
      return
    }
    if (!allowed(host, origin)) {
      return c.json({ error: 'forbidden_host' }, 403)
    }
    if (!sessionOk()) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    await next()
  })

  app.get('/health', (c) => c.json({ ok: true }))

  // Знак «Вожак» лежит в репозитории, не в каталоге данных окна.
  // Иначе при --data-dir путь apps/web/dist указывает мимо файлов и отдача даёт 404.
  app.get('/favicon.ico', (c) => sendBrand(c, 'favicon.ico'))
  app.get('/icon.svg', (c) => sendBrand(c, 'icon.svg'))

  app.get('/api/bots', async (c) => {
    if (desktopData !== undefined) {
      const loaded = loadDesktopBots(desktopData)
      if (loaded.status === 500) {
        console.error(loaded.log)
      }
      return c.json(loaded.body, loaded.status)
    }
    try {
      const raw = await readFile(botsFile, 'utf8')
      const data: unknown = JSON.parse(raw) as unknown
      if (!Array.isArray(data)) {
        return c.json({ error: 'demo_bots_invalid' }, 500)
      }
      return c.json(data)
    } catch {
      // Путь и текст исключения наружу не отдаём.
      return c.json({ error: 'demo_bots_unreadable' }, 500)
    }
  })

  app.get('/api/launcher', (c) => {
    const sent = publish(launcher())
    if (sent.status === 200 && sent.body.ok) {
      return c.json({ ...sent.body, csrf }, sent.status)
    }
    return c.json(sent.body, sent.status)
  })

  app.get('/api/projects', (c) => {
    const result = launcher()
    if (!result.ok) {
      return c.json(result, 422)
    }
    return c.json({ ok: true, projects: result.projects })
  })

  app.get('/api/roster', (c) => {
    const result = launcher()
    if (!result.ok) {
      return c.json(result, 422)
    }
    return c.json({ ok: true, bots: result.bots })
  })

  app.get('/api/chats', (c) => {
    const result = launcher()
    if (!result.ok) {
      return c.json(result, 422)
    }
    return c.json({ ok: true, chats: result.chats })
  })

  app.get('/api/notes', (c) => {
    const result = launcher()
    if (!result.ok) {
      return c.json(result, 422)
    }
    return c.json({ ok: true, notes: result.notes })
  })

  app.get('/api/tasks', (c) => {
    const result = launcher()
    if (!result.ok) {
      return c.json(result, 422)
    }
    return c.json({ ok: true, tasks: result.tasks })
  })

  app.get('/api/sync', (c) => {
    const result = launcher()
    if (!result.ok) {
      return c.json(result, 422)
    }
    return c.json({ ok: true, synced_at: result.synced_at, synced_label: result.synced_label })
  })

  app.get('/api/git', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sent = await readGitSummary(root, options?.configPath, c.req.query('project') ?? '')
    return c.json(sent.body, sent.status)
  })

  app.get('/api/files', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sent = await readProjectTree(root, options?.configPath, c.req.query('project') ?? '')
    return c.json(sent.body, sent.status)
  })

  app.get('/api/docs', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sent = await readProjectDoc(root, options?.configPath, c.req.query('project') ?? '', c.req.query('path') ?? '')
    return c.json(sent.body, sent.status)
  })

  app.get('/api/chat', (c) => {
    c.header('Cache-Control', 'no-store')
    const sent = readBotChat(root, options, c.req.query('bot') ?? '', c.req.query('project') ?? '', c.req.query('chat') ?? '')
    return c.json(sent.body, sent.status)
  })

  app.get('/api/brief', (c) => {
    const body = loadBrief(root, options, {
      project: c.req.query('project') ?? '',
      chat: c.req.query('chat') ?? '',
      task: c.req.query('task') ?? '',
    })
    return c.json(body, briefStatus(body))
  })

  app.get('/api/setup', (c) => {
    // Токен и флаг «файла ещё нет» нельзя отдать из кэша: после записи пульт должен увидеть файл.
    c.header('Cache-Control', 'no-store')
    const sent = describeSetup(root, options?.configPath, csrf)
    return c.json(sent.body, sent.status)
  })

  app.get('/api/setup/source', async (c) => {
    c.header('Cache-Control', 'no-store')
    const host = hostFromContext(c)
    const origin = c.req.header('origin')
    // Чужой сайт не должен дотянуть этот GET до диска и git.
    // Своя страница шлёт GET без Origin: браузер не ставит его на same-origin.
    // Origin, если он есть, обязан быть адресом этой страницы. Токен — до диска.
    if (!requestAllowed(host, origin, boundPort.current)) {
      return c.json({ error: 'forbidden_host' }, 403)
    }
    if (!tokensMatch(csrf, c.req.header('x-csrf-token'))) {
      return c.json({ error: 'csrf' }, 403)
    }
    const report = await inspectSource(root, options?.configPath, c.req.query('path') ?? '')
    return c.json(report, report.ok ? 200 : 422)
  })

  app.post('/api/setup', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!tokensMatch(csrf, c.req.header('x-csrf-token'))) {
      return c.json({ error: 'csrf' }, 403)
    }
    const raw = await c.req.text()
    if (raw.length > SETUP_BODY_LIMIT) {
      return c.json({ error: 'too_large' }, 413)
    }
    let payload: unknown
    try {
      payload = JSON.parse(raw) as unknown
    } catch {
      return c.json({ error: 'json' }, 400)
    }
    const saved = await setupQueue(() => saveSetup(root, options?.configPath, payload))
    return c.json(saved.body, saved.status)
  })

  app.post('/api/merge/decide', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!tokensMatch(csrf, c.req.header('x-csrf-token'))) {
      return c.json({ error: 'csrf' }, 403)
    }
    const raw = await c.req.text()
    if (raw.length > SETUP_BODY_LIMIT) {
      return c.json({ error: 'too_large' }, 413)
    }
    let payload: unknown
    try {
      payload = JSON.parse(raw) as unknown
    } catch {
      return c.json({ error: 'json' }, 400)
    }
    const saved = await setupQueue(() => postDecision(root, options, payload))
    return c.json(saved.body, saved.status)
  })

  app.post('/api/chat', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!tokensMatch(csrf, c.req.header('x-csrf-token'))) {
      return c.json({ error: 'csrf' }, 403)
    }
    const raw = await c.req.text()
    if (raw.length > SETUP_BODY_LIMIT) {
      return c.json({ error: 'too_large' }, 413)
    }
    let payload: unknown
    try {
      payload = JSON.parse(raw) as unknown
    } catch {
      return c.json({ error: 'json' }, 400)
    }
    const saved = await setupQueue(() => postBotChat(root, options, payload))
    return c.json(saved.body, saved.status)
  })

  app.post('/api/brief/send', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!tokensMatch(csrf, c.req.header('x-csrf-token'))) {
      return c.json({ error: 'csrf' }, 403)
    }
    const raw = await c.req.text()
    if (raw.length > SETUP_BODY_LIMIT) {
      return c.json({ error: 'too_large' }, 413)
    }
    let payload: unknown
    try {
      payload = JSON.parse(raw) as unknown
    } catch {
      return c.json({ error: 'json' }, 400)
    }
    const saved = await setupQueue(() => postBriefSend(root, options, payload))
    return c.json(saved.body, saved.status)
  })

  app.get('/api/proposals', async (c) => {
    const sent = await getProposals(root, options, c.req.query('project') ?? '')
    return c.json(sent.body, sent.status)
  })

  app.post('/api/bots/tools', async (c) => {
    return proposalPost(c, (payload) => setupQueue(() => saveBotTools(root, options, payload)), csrf)
  })

  app.get('/api/secrets', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sent = await getSecrets(root, options)
    return c.json(sent.body, sent.status as 200 | 422)
  })

  app.post('/api/secrets', async (c) => {
    return proposalPost(c, (payload) => setupQueue(() => postSecret(root, options, payload, options?.now?.() ?? new Date())), csrf)
  })

  app.post('/api/secrets/check', async (c) => {
    return proposalPost(c, (payload) => checkSecret(payload), csrf)
  })

  app.post('/api/setup/project', async (c) => {
    return proposalPost(c, (payload) => setupQueue(() => appendSetupProject(root, options?.configPath, payload)), csrf)
  })

  app.post('/api/proposals/apply', async (c) => {
    return proposalPost(c, (payload) => setupQueue(() => postProposalApply(root, options, payload)), csrf)
  })

  app.post('/api/proposals/reject', async (c) => {
    return proposalPost(c, (payload) => setupQueue(() => postProposalReject(root, options, payload)), csrf)
  })

  app.post('/api/proposals/revert', async (c) => {
    return proposalPost(c, (payload) => setupQueue(() => postProposalRevert(root, options, payload)), csrf)
  })

  app.post('/api/sync/apply', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!tokensMatch(csrf, c.req.header('x-csrf-token'))) {
      return c.json({ error: 'csrf' }, 403)
    }
    const saved = await setupQueue(() => postSync(root, options))
    return c.json(saved.body, saved.status)
  })

  // Абсолютный root у serveStatic в типах не обещан, поэтому путь относительно cwd.
  if (hasWeb) {
    const relativeDist = path.relative(process.cwd(), webDist)
    app.use('/*', serveStatic({ root: relativeDist }))
  }

  if (options?.testThrow) {
    app.get('/api/boom', () => {
      throw new Error(options.testThrow)
    })
  }

  app.get('*', async (c) => {
    const pathname = new URL(c.req.url).pathname
    if (pathname === '/setup' || pathname === '/setup/') {
      const setupFile = path.join(webDist, 'setup.html')
      if (existsSync(setupFile)) {
        return c.html(await readFile(setupFile, 'utf8'))
      }
    }
    if (pathname.includes('.') && pathname !== '/index.html') {
      return c.text('не найдено', 404)
    }
    if (hasWeb) {
      return c.html(await readFile(indexFile, 'utf8'))
    }
    return c.html(FALLBACK_HTML)
  })

  return app
}

const BRAND_TYPE: Record<'favicon.ico' | 'icon.svg', string> = {
  'favicon.ico': 'image/x-icon',
  'icon.svg': 'image/svg+xml',
}

/** Файл знака из public или из сборки. Каталог данных окна сюда не входит. */
function brandPath(name: 'favicon.ico' | 'icon.svg'): string | null {
  for (const folder of ['apps/web/public', 'apps/web/dist']) {
    const file = path.join(repoRoot(), folder, name)
    if (existsSync(file)) {
      return file
    }
  }
  return null
}

async function sendBrand(
  c: { header: (name: string, value: string) => void; body: (data: Uint8Array | null, status?: number) => Response },
  name: 'favicon.ico' | 'icon.svg',
): Promise<Response> {
  const file = brandPath(name)
  if (file === null) {
    return c.body(null, 404)
  }
  c.header('Content-Type', BRAND_TYPE[name])
  return c.body(new Uint8Array(await readFile(file)))
}

function asNodeServer(server: ServerType): Server {
  return server as Server
}

/**
 * Поднять сервер. hostname передаётся всегда: без него listen открывает все интерфейсы.
 * configPath и now нужны тестам: подмена конфига и часов без перезапуска процесса-родителя.
 */
export async function startServer(options?: { port?: number } & AppOptions): Promise<RunningServer> {
  const root = options?.dataDir ?? repoRoot()
  try {
    const loaded = loadConfigAt(root, selectConfigRequest(root, options?.configPath))
    if (loaded.ok) {
      const dataDir = resolveDataDir(root, loaded.directory, loaded.config.data_dir)
      if (dataDir.ok) {
        await recoverProposals(dataDir.dir, (projectId) => {
          const project = loaded.config.projects.find((item) => item.id === projectId)
          const folder = project?.source.files?.path
          if (!folder) {
            return null
          }
          try {
            return realpathSync(path.isAbsolute(folder) ? folder : path.resolve(loaded.directory, folder))
          } catch {
            return null
          }
        }, options?.now?.() ?? new Date())
      }
    }
  } catch {
    // Восстановление не должно ронять пульт: битый json пропускается внутри.
  }
  const boundPort = options?.boundPort ?? { current: 0 }
  if (options?.sessionToken !== undefined) {
    rememberSecret(options.sessionToken)
  }
  if (options?.desktopHost === true && (options.port ?? DESKTOP_PORT) !== DESKTOP_PORT) {
    throw new Error('Десктоп слушает только порт 8787')
  }
  const app = createApp({ ...options, boundPort })
  const port = options?.port ?? DESKTOP_PORT
  const server = asNodeServer(
    serve({
      fetch: app.fetch,
      hostname: BIND_HOST,
      port,
      // Не подменяем глобальные Request/Response: иначе ломается fetch в том же процессе.
      overrideGlobalObjects: false,
    }),
  )

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = (): void => {
      const listening = server.address()
      if (listening && typeof listening !== 'string') {
        boundPort.current = listening.port
      }
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
  })

  const info = server.address()
  if (info === null || typeof info === 'string') {
    server.close()
    throw new Error('Ожидали TCP-адрес loopback')
  }
  if (info.address !== BIND_HOST) {
    server.close()
    throw new Error('Сервер занял не loopback-адрес')
  }

  return {
    port: info.port,
    address: info.address,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err)
            return
          }
          resolve()
        })
      }),
  }
}
