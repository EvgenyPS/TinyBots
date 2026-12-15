/**
 * FILE: apps/web/src/ui/v6-shell.tsx
 * НАЗНАЧЕНИЕ: тёмная оболочка пульта по сетке v6 (рейл, чаты, сцена).
 * ВХОД: GET /api/launcher. Имена, записки и задачи приходят только оттуда.
 * ВЫХОД: орбита, карточка бота, Задания, Канбан, Правила и бриф в колонке чата.
 * Пустые состояния ведут на /setup — мастер записывает config.yaml. Запрос на мерж — модалка.
 * Карточка бота стоит колонкой справа от орбиты и не накрывает правого бота.
 * Записка старше порога уже помечена сервером: здесь только серый цвет и слово «устарело».
 */

import { BORED_AFTER_MS, DONE_HOLD_MS, visibleState, type BotEvent } from '../avatars3d/state-for-event'
import type { Avatar3dState } from '../avatars3d/states'
import { ApiChat } from './api-chat'
import { ChatAvatar } from './chat-avatar'
import { BriefPanel } from './brief-panel'
import { DocsPanel } from './docs-panel'
import { FilesPanel } from './files-panel'
import { GitPanel } from './git-panel'
import { MergeModal, ProposalDrawer, ProposalModal, proposalBadgeCount, proposalCardMeta, type DecideInput, type MergeView, type ProposalView } from './merge-modal'
import { SecretsPanel } from './secrets-panel'

import { useEffect, useState } from 'react'

type Note = {
  bot_id: string
  status: 'ok' | 'missing' | 'broken'
  stale: boolean
  updated_label: string | null
  text: string | null
  question_to_owner: string | null
  state: string | null
}

type Bot = {
  id: string
  name: string
  role: string
  paused: boolean
  lead: boolean
  transport?: 'grok' | 'api'
  provider?: string | null
  model?: string | null
  usage_label?: string | null
  project_tools?: 'off' | 'read' | 'propose' | null
  apply_mode?: 'git' | 'files' | null
  avatar_id?: string | null
  avatar_color?: string | null
}
type Project = {
  id: string
  title: string
  letter: string
  lead_id: string
  lead_name: string
  has_git?: boolean
  allow_bot_tools?: boolean
  respect_gitignore?: boolean
  folder_git?: boolean
}
type Chat = {
  id: string
  project_id: string
  title: string
  lead_id: string
  lead_name: string
  members: Array<{ id: string; name: string }>
  rules: { do: string; dont: string }
}
type Task = {
  id: string
  project_id: string
  chat_id: string
  chat_title: string
  assignee_id: string
  assignee_name: string
  goal: string
  status: string
}
type View = {
  ok: true
  timezone: string
  synced_label: string | null
  owner: { name: string; initials: string }
  delivery: 'clipboard' | 'queue'
  economy: { wake: string; reply_limit: string; max_wakes_per_task: number; stale_after_hours: number }
  projects: Project[]
  bots: Bot[]
  chats: Chat[]
  tasks: Task[]
  notes: Note[]
  merge_requests: MergeView[]
}
type Failure = { ok: false; file: string; line: number; reason: string }
type Load = { kind: 'loading' } | { kind: 'network' } | { kind: 'config'; failure: Failure } | { kind: 'ready'; data: View }
type Panel = 'orbit' | 'tasks' | 'kanban' | 'rules' | 'files' | 'git' | 'docs'

const COLORS = ['#c4b5fd', '#93c5fd', '#86efac', '#fdba74', '#f9a8d4', '#fde68a', '#a5b4fc', '#99f6e4']
const RAIL = ['#c4b5fd', '#93c5fd', '#fdba74', '#86efac']

const COLUMNS: Array<{ id: string; title: string; hint: string; statuses: string[] }> = [
  { id: 'new', title: 'Очередь', hint: 'Сюда попадают новые задачи', statuses: ['new'] },
  { id: 'working', title: 'В работе', hint: 'Сюда попадают задачи в работе и блок', statuses: ['working', 'blocked'] },
  { id: 'review', title: 'На проверке', hint: 'Сюда попадают задачи на проверке', statuses: ['review'] },
  { id: 'done', title: 'Готово', hint: 'Сюда попадают готовые задачи', statuses: ['done'] },
]

const STATUS_LABEL: Record<string, string> = {
  new: 'очередь',
  working: 'в работе',
  review: 'на проверке',
  done: 'готово',
  blocked: 'блок',
}

function isView(value: unknown): value is View {
  if (!value || typeof value !== 'object') {
    return false
  }
  const row = value as { ok?: unknown; projects?: unknown; bots?: unknown; notes?: unknown; merge_requests?: unknown }
  return row.ok === true && Array.isArray(row.projects) && Array.isArray(row.bots) && Array.isArray(row.notes) && Array.isArray(row.merge_requests)
}

function isFailure(value: unknown): value is Failure {
  if (!value || typeof value !== 'object') {
    return false
  }
  const row = value as { ok?: unknown; file?: unknown; line?: unknown; reason?: unknown }
  return row.ok === false && typeof row.file === 'string' && typeof row.line === 'number' && typeof row.reason === 'string'
}

function colorFor(id: string): string {
  let n = 0
  for (const ch of id) {
    n = (n + ch.charCodeAt(0)) % COLORS.length
  }
  return COLORS[n] ?? COLORS[0]
}

function noteOf(data: View, botId: string): Note | undefined {
  return data.notes.find((note) => note.bot_id === botId)
}

function botsForProject(data: View, project: Project): Bot[] {
  const ids = new Set<string>([project.lead_id])
  for (const chat of data.chats) {
    if (chat.project_id !== project.id) {
      continue
    }
    ids.add(chat.lead_id)
    for (const member of chat.members) {
      ids.add(member.id)
    }
  }
  return data.bots.filter((bot) => ids.has(bot.id))
}

function Mark(props: { id: string; name: string; lead: boolean; dim: boolean }) {
  const letter = Array.from(props.name)[0] ?? '?'
  return (
    <span className={props.dim ? 'mark is-dim' : 'mark'} style={{ background: colorFor(props.id) }} aria-label={props.name}>
      {letter}
      {props.lead ? <i className="crown" aria-hidden="true" /> : null}
    </span>
  )
}

function NoteBlock(props: { note: Note | undefined; testId: string }) {
  const note = props.note
  if (!note || note.status !== 'ok' || !note.updated_label) {
    return (
      <span className="note is-missing" data-testid={props.testId} data-status={note?.status ?? 'missing'}>
        нет записки
      </span>
    )
  }
  return (
    <span className={note.stale ? 'note is-stale' : 'note'} data-testid={props.testId} data-status="ok">
      {note.text ? <span className="note-text">{note.text}</span> : null}
      <span className="note-time">обновлено {note.updated_label}</span>
      {note.stale ? <span className="stale-tag">устарело</span> : null}
    </span>
  )
}

function EmptyState(props: { kind: 'projects' | 'bots' | 'notes' }) {
  const copy = {
    projects: {
      title: 'Проекта пока нет',
      text: 'Команда готова — добавьте первый проект: папку, доступ и чат.',
    },
    bots: {
      title: 'Нет ботов',
      text: 'В конфиге нет ни одного бота. Орбита и карточки соберутся после добавления.',
    },
    notes: {
      title: 'Нет записок',
      text: 'Файлов статуса нет. На орбите и в карточке написано «нет записки».',
    },
  }[props.kind]
  return (
    <section className="empty" data-testid="empty-state" data-kind={props.kind}>
      <h2>{copy.title}</h2>
      <p>{copy.text}</p>
      <a className="btn primary" href={props.kind === 'projects' ? '/setup?step=project' : '/setup'} data-testid="setup-link">{props.kind === 'projects' ? 'Добавить проект' : 'Настроить'}</a>
    </section>
  )
}

function BotTools(props: {
  bot: Bot
  project: Project
  csrf: string
  onDone: () => void
  onClose: () => void
}) {
  const folderGit = props.project.folder_git === true
  const [level, setLevel] = useState<'off' | 'read' | 'propose'>(props.bot.project_tools ?? 'off')
  const [mode, setMode] = useState<'git' | 'files'>(props.bot.apply_mode === 'git' && folderGit ? 'git' : props.bot.apply_mode === 'files' ? 'files' : folderGit ? 'git' : 'files')
  const [allow, setAllow] = useState(props.project.allow_bot_tools === true)
  const [ignore, setIgnore] = useState(props.project.respect_gitignore !== false)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function save() {
    if (!props.csrf || busy) {
      return
    }
    setBusy(true)
    setNote(null)
    try {
      const res = await fetch('/api/bots/tools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': props.csrf },
        body: JSON.stringify({
          bot_id: props.bot.id,
          project_id: props.project.id,
          project_tools: level,
          apply_mode: mode === 'git' && folderGit ? 'git' : 'files',
          allow_bot_tools: allow,
          respect_gitignore: ignore,
        }),
      })
      if (!res.ok) {
        setNote('Не записалось')
        return
      }
      setNote('Записано')
      props.onDone()
    } catch {
      setNote('Не записалось')
    } finally {
      setBusy(false)
    }
  }
  const [tab, setTab] = useState('access')
  const api = props.bot.transport === 'api'
  return (
    <div className="modal-bg pm-center">
      <div className="set" role="dialog" aria-modal="true" aria-label="Настройки бота" data-testid="bot-settings-dialog">
        <div className="set-h">
          <div>
            <div className="k">{props.bot.name} · {props.bot.role}</div>
            <h2>Настройки</h2>
          </div>
          <button type="button" className="x" onClick={props.onClose} aria-label="Закрыть настройки">×</button>
        </div>
        <div className="set-tabs">
          <button type="button" className={tab === 'main' ? 'on' : ''} onClick={() => setTab('main')}>Основное</button>
          {api ? <button type="button" className={tab === 'model' ? 'on' : ''} onClick={() => setTab('model')}>Модель и ключ</button> : <button type="button" className={tab === 'chats' ? 'on' : ''} onClick={() => setTab('chats')}>Чаты</button>}
          <button type="button" className={tab === 'access' ? 'on' : ''} onClick={() => setTab('access')}>Доступ к проекту</button>
          {api ? <button type="button" className={tab === 'limits' ? 'on' : ''} onClick={() => setTab('limits')}>Лимиты</button> : null}
        </div>
        <div className="set-b">
          {tab === 'main' ? <p className="sub">Имя, роль и транспорт задаются при создании бота. Здесь их не переписываем.</p> : null}
          {tab === 'model' && api ? <p className="sub">Ключ провайдера хранится вне конфига, в переменной окружения. Модель меняется в конфиге, не в этом окне.</p> : null}
          {tab === 'chats' && !api ? <p className="sub">Чаты бота задаются в мастере. Здесь их не переписываем.</p> : null}
          {tab === 'limits' && api ? <p className="sub">Лимиты ответа и пробуждений — общие на проект, шаг «Экономия» мастера.</p> : null}
          {tab === 'access' && !api ? (
            <div>
              <div className="grok-note" data-testid="bot-tools-grok">
                <span className="av" aria-hidden="true" />
                <div>
                  <b>У Grok нет доступа к папке</b>
                  <p>Он работает в своём окне. Файлы проекта ему не отдаются.</p>
                  <ul>
                    <li>Инструменты чтения и предложений только у своего бота по API.</li>
                    <li>Ключ и модель Grok сюда не переносятся.</li>
                  </ul>
                </div>
              </div>
              <div className="alert info"><b>Создайте своего бота по API</b>, если нужен доступ к файлам проекта.</div>
            </div>
          ) : null}
          {tab === 'access' && api ? (
            <div data-testid="bot-tools" className={level === 'off' ? 'access off' : 'access'}>
              <div className="rcards" data-testid="bot-tools-level">
                <label className={level === 'off' ? 'rcard on' : 'rcard'}>
                  <input type="radio" name={`tools-${props.bot.id}`} data-testid="bot-tools-off" checked={level === 'off'} onChange={() => setLevel('off')} />
                  <b>Выключено</b>
                  <small>бот не видит файлы</small>
                  <span className="def">по умолчанию</span>
                </label>
                <label className={level === 'read' ? 'rcard on' : 'rcard'}>
                  <input type="radio" name={`tools-${props.bot.id}`} data-testid="bot-tools-read" checked={level === 'read'} onChange={() => { setLevel('read'); setAllow(true) }} />
                  <b>Только чтение</b>
                  <small>поиск и чтение файлов</small>
                </label>
                <label className={level === 'propose' ? 'rcard on' : 'rcard'}>
                  <input type="radio" name={`tools-${props.bot.id}`} data-testid="bot-tools-propose" checked={level === 'propose'} onChange={() => { setLevel('propose'); setAllow(true) }} />
                  <b>Чтение и правки</b>
                  <small>бот предлагает, применяете вы</small>
                </label>
              </div>
              {level === 'off' ? <p className="hint-off">Пока выключено, переключатели ниже не действуют.</p> : null}
              <div className={level === 'off' ? 'off-area' : undefined}>
                <label className="sw">
                  <input data-testid="bot-tools-allow" type="checkbox" checked={allow} onChange={(event) => setAllow(event.target.checked)} />
                  Разрешить инструментам читать эту папку
                </label>
                <label className="sw">
                  <input data-testid="bot-tools-ignore" type="checkbox" checked={ignore} onChange={(event) => setIgnore(event.target.checked)} />
                  Не читать файлы из .gitignore
                </label>
                <div className="seg" data-testid="bot-apply-mode">
                  <label className={mode === 'git' ? 'on' : ''}>
                    <input type="radio" name={`apply-${props.bot.id}`} data-testid="bot-apply-git" checked={mode === 'git'} disabled={!folderGit} onChange={() => setMode('git')} />
                    Git-ветка {folderGit ? <span className="rec">реком.</span> : null}
                  </label>
                  <label className={mode === 'files' ? 'on' : ''}>
                    <input type="radio" name={`apply-${props.bot.id}`} data-testid="bot-apply-files" checked={mode === 'files'} onChange={() => setMode('files')} />
                    Снимок файлов
                  </label>
                </div>
                {folderGit ? null : <p className="sub" data-testid="bot-apply-why">В папке нет git — ветка недоступна, останется снимок.</p>}
              </div>
              <div className="alert warn">Прочитанные файлы уходят провайдеру модели по вашему ключу и тратят токены. .env, ключи, сертификаты и .git бот не видит никогда.</div>
              <div className="alert info">Защиты те же: без удаления и переименования, не больше 20 файлов, не больше половины файла.</div>
            </div>
          ) : null}
        </div>
        <div className="set-f">
          {api ? <span className="sub">Изменения действуют со следующего хода бота</span> : null}
          <span className="sp" />
          {api ? <button type="button" className="btn" onClick={props.onClose}>Отмена</button> : null}
          {api ? <button type="button" className="btn primary" data-testid="bot-tools-save" disabled={busy} onClick={() => void save()}>Сохранить</button> : <button type="button" className="btn primary" onClick={props.onClose}>Закрыть</button>}
          {note ? <p className="sub" data-testid="bot-tools-note">{note}</p> : null}
        </div>
      </div>
    </div>
  )
}

export function Dashboard() {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [tick, setTick] = useState(0)
  const [projectId, setProjectId] = useState<string | null>(null)
  const [chatId, setChatId] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel>('orbit')
  const [botId, setBotId] = useState<string | null>(null)
  const [csrf, setCsrf] = useState('')
  const [mergeId, setMergeId] = useState<string | null>(null)
  const [proposals, setProposals] = useState<ProposalView[]>([])
  const [storageWarning, setStorageWarning] = useState<string | null>(null)
  const [proposalId, setProposalId] = useState<string | null>(null)
  const [listOpen, setListOpen] = useState(false)
  const [notice, setNotice] = useState<'applied' | 'rejected' | 'reverted' | null>(null)
  const [theme, setTheme] = useState<'dark' | 'light'>('dark')
  const [live, setLive] = useState<{ event: BotEvent; at: number }>({ event: { kind: 'idle' }, at: Date.now() })
  const [faceNow, setFaceNow] = useState(() => Date.now())
  const [toast, setToast] = useState<string | null>(null)
  const [revertOpen, setRevertOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [settingsOn, setSettingsOn] = useState(false)
  const [secretsOn, setSecretsOn] = useState(() => new URLSearchParams(window.location.search).get('secrets') === '1')

  useEffect(() => {
    const saved = window.localStorage.getItem('tinybots-theme')
    const next = saved === 'light' ? 'light' : 'dark'
    setTheme(next)
    document.documentElement.dataset.theme = next
  }, [])

  useEffect(() => {
    const at = Date.now()
    setLive({ event: { kind: 'idle' }, at })
    setFaceNow(at)
  }, [chatId])

  useEffect(() => {
    const quiet = live.event.kind === 'idle' || live.event.kind === 'quiet'
    if (live.event.kind !== 'done' && !quiet) {
      return
    }
    const limit = live.event.kind === 'done' ? DONE_HOLD_MS : BORED_AFTER_MS
    const left = limit - (Date.now() - live.at)
    if (left <= 0) {
      setFaceNow(Date.now())
      return
    }
    const timer = window.setTimeout(() => setFaceNow(Date.now()), left)
    return () => window.clearTimeout(timer)
  }, [live])

  useEffect(() => {
    let cancelled = false
    fetch('/api/launcher', { cache: 'no-store' })
      .then(async (res) => {
        const body: unknown = await res.json()
        if (cancelled) {
          return
        }
        if (isView(body)) {
          const token = (body as { csrf?: unknown }).csrf
          setCsrf(typeof token === 'string' ? token : '')
          setLoad({ kind: 'ready', data: body })
          return
        }
        if (isFailure(body)) {
          setLoad({ kind: 'config', failure: body })
          return
        }
        setLoad({ kind: 'network' })
      })
      .catch(() => {
        if (!cancelled) {
          setLoad({ kind: 'network' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [tick])

  useEffect(() => {
    if (load.kind !== 'ready') {
      return
    }
    const data = load.data
    const project = data.projects.find((item) => item.id === projectId) ?? data.projects[0]
    if (project && project.id !== projectId) {
      setProjectId(project.id)
    }
    const chats = project ? data.chats.filter((chat) => chat.project_id === project.id) : []
    if (project && !chats.some((chat) => chat.id === chatId)) {
      setChatId(chats[0]?.id ?? null)
    }
    if (project && !project.has_git && panel === 'git') {
      setPanel('files')
    }
    document.title = project ? `Пульт · ${project.title}` : 'Пульт'
  }, [load, projectId, chatId, panel])

  useEffect(() => {
    if (!projectId) {
      return
    }
    let cancelled = false
    fetch(`/api/proposals?project=${encodeURIComponent(projectId)}`, { cache: 'no-store' })
      .then(async (res) => {
        const body: unknown = await res.json()
        if (cancelled || !body || typeof body !== 'object') {
          return
        }
        const list = (body as { proposals?: unknown; storage_warning?: unknown }).proposals
        const warning = (body as { storage_warning?: unknown }).storage_warning
        if (Array.isArray(list)) {
          setProposals(list as ProposalView[])
        }
        setStorageWarning(typeof warning === 'string' && warning.length > 0 ? warning : null)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [projectId, tick])

  if (load.kind === 'loading') {
    return <main className="setup" data-testid="loading">Загрузка пульта</main>
  }
  if (load.kind === 'network') {
    return (
      <main className="setup" data-testid="load-error">
        <h1>Пульт не ответил</h1>
        <button type="button" className="btn primary" onClick={() => setTick((n) => n + 1)}>Повторить</button>
      </main>
    )
  }
  if (load.kind === 'config') {
    const failure = load.failure
    return (
      <main className="setup" data-testid="config-error">
        <p className="k">Конфиг не открылся</p>
        <h1>Проверьте файл</h1>
        <p>Сервер работает. Исправьте конфиг и обновите страницу.</p>
        <dl className="error-list">
          <div>
            <dt>Файл</dt>
            <dd data-testid="config-error-file">{failure.file}</dd>
          </div>
          <div>
            <dt>Строка</dt>
            <dd data-testid="config-error-line">{failure.line}</dd>
          </div>
          <div>
            <dt>Причина</dt>
            <dd data-testid="config-error-reason">{failure.reason}</dd>
          </div>
        </dl>
      </main>
    )
  }

  const data = load.data
  const project = data.projects.find((item) => item.id === projectId) ?? null
  const chats = project ? data.chats.filter((chat) => chat.project_id === project.id) : []
  const chat = chats.find((item) => item.id === chatId) ?? null
  const leadBot = chat ? data.bots.find((bot) => bot.id === chat.lead_id) ?? null : null
  function faceOf(botId: string): Avatar3dState {
    const rows = proposals.filter((item) => item.bot_id === botId)
    const mine = chat?.lead_id === botId
    return visibleState({
      event: mine ? live.event : { kind: 'idle' },
      eventAt: live.at,
      now: faceNow,
      confirm: rows.some((item) => item.state === 'proposed'),
      checkFailed: rows.some((item) => item.ci?.status === 'failed'),
    })
  }
  const team = project ? botsForProject(data, project) : []
  const tasks = project ? data.tasks.filter((task) => task.project_id === project.id) : []
  const selected = team.find((bot) => bot.id === botId) ?? null
  const notesMissing = data.bots.length > 0 && data.notes.length > 0 && data.notes.every((note) => note.status !== 'ok')
  const blank = data.projects.length === 0 ? 'projects' : data.bots.length === 0 ? 'bots' : null
  const requests = project ? data.merge_requests.filter((item) => item.project_id === project.id) : []
  const awaiting = requests.filter((item) => item.state === 'awaiting_owner')
  const threadItems = chat ? proposals.filter((item) => item.bot_id === chat.lead_id) : []
  const badge = proposalBadgeCount(threadItems)
  const cardMeta = threadItems[0] ? proposalCardMeta(threadItems[0]) : null
  const openProposal = proposals.find((item) => item.id === proposalId) ?? null
  const merged = requests.filter((item) => item.state === 'merged')
  const openMr = requests.find((item) => item.id === mergeId) ?? null

  async function askBot(item: ProposalView, kind: 'update' | 'write' = 'update') {
    const target = chats.find((row) => row.lead_id === item.bot_id)
    if (!csrf || !target) {
      setToast('Нет чата этого бота, попросить некого.')
      return
    }
    setBusy(true)
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({
          bot: item.bot_id,
          text: kind === 'write'
            ? `По поводу предложения ${item.id}. Старое не применяй.`
            : `Предложение ${item.id} не применилось: проект изменился. Обнови правку новым предложением. Старое не применяй.`,
          project: item.project_id,
          chat: target.id,
        }),
      })
      if (!res.ok) {
        setToast('Бот не ответил. Старое предложение не применено.')
        return
      }
      setToast('Попросила бота обновить. Старое предложение не применено.')
      setTick((n) => n + 1)
    } catch {
      setToast('Бот не ответил. Старое предложение не применено.')
    } finally {
      setBusy(false)
    }
  }

  async function actProposal(kind: 'apply' | 'reject' | 'revert', item: ProposalView) {
    if (!csrf) {
      setToast('Сессия пульта устарела. Обновите страницу.')
      return
    }
    setBusy(true)
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 200_000)
    try {
      const res = await fetch(`/api/proposals/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ id: item.id, patch_sha256: item.patch_sha256 }),
        signal: controller.signal,
      })
      const body: unknown = await res.json()
      const message = body && typeof body === 'object' && typeof (body as { message?: unknown }).message === 'string'
        ? (body as { message: string }).message
        : ''
      if (!res.ok) {
        setNotice(null)
        setTick((n) => n + 1)
        if (kind !== 'apply') {
          setToast(message || 'Предложение не изменилось.')
        }
        return
      }
      setNotice(kind === 'apply' ? 'applied' : kind === 'reject' ? 'rejected' : 'reverted')
      setTick((n) => n + 1)
    } catch {
      setToast('Пульт не ответил за 200 с. Обновите страницу и проверьте предложение.')
    } finally {
      window.clearTimeout(timer)
      setBusy(false)
    }
  }

  async function synchronize() {
    if (csrf) {
      await fetch('/api/sync/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: '{}',
      })
    }
    setTick((n) => n + 1)
  }

  async function decide(input: DecideInput) {
    setBusy(true)
    try {
      const res = await fetch('/api/merge/decide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify(input),
      })
      const body = (await res.json()) as { ok?: boolean }
      setToast(body.ok
        ? 'Решение записано. Синхронизируйте, чтобы доставить его на бокс.'
        : 'Решение не записалось')
      setTick((n) => n + 1)
    } finally {
      setBusy(false)
    }
  }

  async function confirmRevert() {
    const target = merged[0]
    if (!target) {
      return
    }
    await decide({
      id: target.id,
      action: 'revert',
      feedback: '',
      sent_to_chats: [],
      accept_risk: false,
    })
    setRevertOpen(false)
  }

  return (
    <div className="app" data-testid="shell">
      <nav className="rail" aria-label="Проекты">
        <img className="logo" src="/icon.svg" alt="" title="Пульт" width={32} height={32} />
        {data.projects.map((item, index) => (
          <button
            key={item.id}
            type="button"
            className={item.id === project?.id ? 'pr on' : 'pr'}
            style={{ background: RAIL[index % RAIL.length] }}
            title={item.title}
            data-testid={`project-${item.id}`}
            onClick={() => {
              setProjectId(item.id)
              setBotId(null)
            }}
          >
            {item.letter}
          </button>
        ))}
        <a className="pr-add" href="/setup?step=project" aria-label="Добавить проект">+</a>
        <span className="sp" />
        <div className="me" title={data.owner.name}>{data.owner.initials}</div>
      </nav>

      <aside className="chats">
        <div className="proj-h">
          <div className="k">Проект</div>
          <h1 data-testid="project-title">{project ? project.title : 'Нет проекта'}</h1>
          <p className="sub" data-testid="owner-name">владелец {data.owner.name}</p>
          {project ? <p className="sub" data-testid="project-lead">главный {project.lead_name}</p> : null}
        </div>
        <div className="list">
          <div className="k">Чаты проекта</div>
          {chats.length === 0 ? <p className="sub pad-inline">Нет чатов</p> : null}
          {chats.map((item) => (
            <button
              key={item.id}
              type="button"
              className={item.id === chat?.id ? 'chat-item on' : 'chat-item'}
              data-testid={`chat-${item.id}`}
              onClick={() => setChatId(item.id)}
            >
              <span className="clist">
                <b>{item.title}</b>
                {proposalBadgeCount(proposals.filter((row) => row.bot_id === item.lead_id)) > 0 ? (
                  <span className="bdg">{proposalBadgeCount(proposals.filter((row) => row.bot_id === item.lead_id))}</span>
                ) : null}
              </span>
              <i>{item.lead_name}</i>
            </button>
          ))}
        </div>
      </aside>

      <div className="stage">
        <header className="top">
          <nav className="tabs" aria-label="Разделы">
            <button type="button" className={panel === 'orbit' ? 'tab on' : 'tab'} data-testid="tab-orbit" onClick={() => setPanel('orbit')}>Команда</button>
            <button type="button" className={panel === 'tasks' ? 'tab on' : 'tab'} data-testid="tab-tasks" onClick={() => setPanel('tasks')}>Задания</button>
            <button type="button" className={panel === 'kanban' ? 'tab on' : 'tab'} data-testid="tab-kanban" onClick={() => setPanel('kanban')}>Канбан</button>
            <button type="button" className={panel === 'files' ? 'tab on' : 'tab'} data-testid="tab-files" onClick={() => setPanel('files')}>Файлы</button>
            {project?.has_git ? (
              <button type="button" className={panel === 'git' ? 'tab on' : 'tab'} data-testid="tab-git" onClick={() => setPanel('git')}>Git</button>
            ) : null}
            <button type="button" className={panel === 'docs' ? 'tab on' : 'tab'} data-testid="tab-docs" onClick={() => setPanel('docs')}>Документация</button>
            <button type="button" className={panel === 'rules' ? 'tab on' : 'tab'} data-testid="tab-rules" onClick={() => setPanel('rules')}>Правила</button>
          </nav>
          <div className="acts">
            <button type="button" className="btn" data-testid="secrets-open" onClick={() => setSecretsOn(true)}>Ключи</button>
            <button
              type="button"
              className="btn"
              data-testid="merge-requests"
              disabled={awaiting.length === 0}
              title={awaiting.length === 0 ? 'Нет запросов на мерж' : 'Открыть запросы'}
              onClick={() => setMergeId(awaiting[0]?.id ?? null)}
            >
              Запросы <span className="bdg">{awaiting.length}</span>
            </button>
            <span className="sr" data-testid="merge-requests-reason">{awaiting.length === 0 ? 'Нет запросов на мерж' : 'Открыть запросы'}</span>
            <button
              type="button"
              className="btn icon"
              data-testid="theme-toggle"
              title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
              aria-label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
              onClick={() => {
                const next = theme === 'dark' ? 'light' : 'dark'
                setTheme(next)
                document.documentElement.dataset.theme = next
                window.localStorage.setItem('tinybots-theme', next)
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19" /></svg>
            </button>
            {storageWarning ? <p className="warn-box" data-testid="storage-warning">{storageWarning}</p> : null}
            <button
              type="button"
              className="btn icon"
              data-testid="revert"
              disabled={merged.length === 0}
              title={merged.length === 0 ? 'Нет смерженного запроса, откатывать нечего' : 'Откатить смерженный запрос'}
              aria-label="Откатить"
              onClick={() => setRevertOpen(true)}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 8h11a5 5 0 010 10H8M4 8l4-4M4 8l4 4" /></svg>
            </button>
            <span className="sr" data-testid="revert-reason">{merged.length === 0 ? 'Нет смерженного запроса, откатывать нечего' : 'Откатить смерженный запрос'}</span>
            <span className="sr" data-testid="merge-status">{requests.length === 0 ? 'запросов нет' : requests.map((item) => `${item.id}:${item.state}`).join(' ')}</span>
            <span className="sr" data-testid="sync-label">{data.synced_label ? `данные на ${data.synced_label}` : 'данные на —'}</span>
            <button
              type="button"
              className="btn icon"
              data-testid="sync"
              title={data.synced_label ? `Синхронизировать · данные на ${data.synced_label}` : 'Синхронизировать'}
              aria-label="Синхронизировать"
              onClick={() => void synchronize()}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 12a8 8 0 0113-6l2-2v6h-6l2-2a5 5 0 00-8 2M20 12a8 8 0 01-13 6l-2 2v-6h6l-2 2a5 5 0 008-2" /></svg>
            </button>
          </div>
          {requests.filter((item) => item.error).map((item) => (
            <p key={item.id} className="merge-error" data-testid="merge-fault" data-mr={item.id}>{item.id}: {item.error}</p>
          ))}
        </header>
        <div className="stage-body">
          <main className="workspace">
            {blank ? <EmptyState kind={blank} /> : null}
            {!blank && notesMissing ? <EmptyState kind="notes" /> : null}
            {!blank && panel === 'orbit' ? (
              <section className={selected ? 'orbit-wrap card has-card' : 'orbit-wrap card'} data-testid="orbit">
                <div className="orbit-head">
                  <h2>Команда {project?.title}</h2>
                  <p className="sub">{project?.lead_name} — главный в проекте. Нажмите на бота — откроется карточка.</p>
                </div>
                <div className="orbit-box" data-testid="orbit-box">
                  {team.map((bot, index) => {
                    const note = noteOf(data, bot.id)
                    const chief = bot.id === project?.lead_id
                    const dim = bot.paused || !note || note.status !== 'ok' || note.stale
                    const angle = team.length <= 1 ? 0 : (Math.PI * 2 * index) / team.length - Math.PI / 2
                    const style = chief
                      ? { left: '50%', top: '46%' }
                      : {
                          left: `${50 + Math.cos(angle) * 34}%`,
                          top: `${46 + Math.sin(angle) * 30}%`,
                        }
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        className={chief ? 'bot-node chief' : 'bot-node'}
                        style={style}
                        data-testid={`orbit-bot-${bot.id}`}
                        onClick={() => setBotId(bot.id)}
                      >
                        <Mark id={bot.id} name={bot.name} lead={bot.lead} dim={dim} />
                        <span className="nm">{bot.name}</span>
                        <span className="rl">{bot.paused ? 'пауза' : bot.role}</span>
                        <NoteBlock note={note} testId={`orbit-note-${bot.id}`} />
                      </button>
                    )
                  })}
                </div>
                {selected ? (
                  <aside className="bot-card card" data-testid="bot-card" data-bot={selected.id}>
                    <div className="card-h">
                      <Mark id={selected.id} name={selected.name} lead={selected.lead} dim={selected.paused} />
                      <div>
                        <h3>{selected.name}</h3>
                        <p className="sub">{selected.role}</p>
                      </div>
                      <button type="button" className="close-x" onClick={() => setBotId(null)} aria-label="Закрыть">×</button>
                    </div>
                    <h4>Записка</h4>
                    <NoteBlock note={noteOf(data, selected.id)} testId="card-note" />
                    {selected.transport === 'api' ? (
                      <p className="sub" data-testid="card-usage">{selected.usage_label ?? 'нет данных'}</p>
                    ) : null}
                    {noteOf(data, selected.id)?.question_to_owner ? (
                      <p className="question">{noteOf(data, selected.id)?.question_to_owner}</p>
                    ) : null}
                    {project ? (
                      <button type="button" className="btn" data-testid="bot-settings" onClick={() => setSettingsOn(true)}>Настройки</button>
                    ) : null}
                    <h4>Задачи</h4>
                    <ul className="plain">
                      {tasks.filter((task) => task.assignee_id === selected.id).map((task) => (
                        <li key={task.id}>{task.goal}</li>
                      ))}
                    </ul>
                    <h4>Чаты</h4>
                    <ul className="plain">
                      {chats.filter((item) => item.members.some((member) => member.id === selected.id) || item.lead_id === selected.id).map((item) => (
                        <li key={item.id}>{item.title}{item.lead_id === selected.id ? ' · главный' : ''}</li>
                      ))}
                    </ul>
                  </aside>
                ) : null}
              </section>
            ) : null}
            {!blank && panel === 'tasks' ? (
              <section data-testid="tasks-panel">
                <h2>Задания</h2>
                <ul className="task-list">
                  {tasks.map((task) => (
                    <li key={task.id} data-testid={`task-${task.id}`}>
                      <b>{task.goal}</b>
                      <span>{task.assignee_name}</span>
                      <span className="st">{STATUS_LABEL[task.status] ?? task.status}</span>
                    </li>
                  ))}
                </ul>
                {tasks.length === 0 ? <p className="sub">Задач в этом проекте нет.</p> : null}
              </section>
            ) : null}
            {!blank && panel === 'kanban' ? (
              <section className="board" data-testid="kanban">
                {COLUMNS.map((column) => {
                  const cards = tasks.filter((task) => column.statuses.includes(task.status))
                  return (
                    <div key={column.id} className="col" data-testid={`column-${column.id}`}>
                      <h3>{column.title} <b>{cards.length}</b></h3>
                      {cards.length === 0 ? <p className="hint">{column.hint}</p> : null}
                      {cards.map((task) => (
                        <article key={task.id} className="ticket" data-testid={`task-${task.id}`}>
                          <span className="tag">{task.chat_title}</span>
                          <h4>{task.goal}</h4>
                          <p>{task.assignee_name} · {STATUS_LABEL[task.status] ?? task.status}</p>
                        </article>
                      ))}
                    </div>
                  )
                })}
              </section>
            ) : null}
            {!blank && panel === 'files' && project ? <FilesPanel projectId={project.id} /> : null}
            {!blank && panel === 'git' && project?.has_git ? <GitPanel projectId={project.id} /> : null}
            {!blank && panel === 'docs' && project ? <DocsPanel projectId={project.id} /> : null}
            {!blank && panel === 'rules' ? (
              <section className="card pad rules" data-testid="rules-panel">
                <h2>Правила</h2>
                <p className="sub">
                  Базовые правила включены всегда. Ниже — то, что задано в конфиге.
                  Порог записки: {data.economy.stale_after_hours} ч. Ответ: {data.economy.reply_limit}. Пробуждений на задачу: {data.economy.max_wakes_per_task}.
                </p>
                {chats.map((item) => (
                  <div key={item.id} className="rule">
                    <h3>{item.title}</h3>
                    <p data-testid={`rules-do-${item.id}`}>Делают: {item.rules.do}</p>
                    <p>Не делают: {item.rules.dont}</p>
                    <p className="sub">Главный в чате: {item.lead_name}</p>
                  </div>
                ))}
              </section>
            ) : null}
          </main>
          <aside className="detail">
            {chat ? (
              <>
                <div className="th">
                  <div className="th-lead">
                    {leadBot?.avatar_id ? (
                      <ChatAvatar
                        id={leadBot.avatar_id}
                        color={leadBot.avatar_color ?? null}
                        state={faceOf(leadBot.id)}
                        size={44}
                        theme={theme}
                        testId="chat-avatar"
                      />
                    ) : null}
                    <div>
                      <div className="k">Чат</div>
                      <h2>{chat.title}</h2>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={badge > 0 ? 'pbadge has' : 'pbadge zero'}
                    data-testid="proposals"
                    title={badge > 0 ? 'Открыть предложения' : 'Нет предложений'}
                    onClick={() => setListOpen(true)}
                  >
                    {badge > 0 ? (
                      <>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M7 3h7l5 5v13H7zM14 3v5h5" /></svg>
                        Предложения
                        <span className="n">{badge}</span>
                      </>
                    ) : 'Нет предложений'}
                  </button>
                </div>
                <p className="sub">главный {chat.lead_name}</p>
                {badge > 0 && cardMeta && threadItems[0] ? (
                  <button type="button" className="pcard" onClick={() => { setNotice(null); setProposalId(threadItems[0]?.id ?? null) }}>
                    <span className="pcard-body">
                      <span className="pcard-l1">
                        <b>{cardMeta.title}</b>
                        <span className={`chip ${cardMeta.chipClass}`}>{cardMeta.chip}</span>
                      </span>
                      <span className="pcard-l2">{cardMeta.line}</span>
                    </span>
                    <span className="pcard-open">Открыть</span>
                  </button>
                ) : null}
                {project ? (
                  <BriefPanel
                    key={chat.id}
                    projectId={project.id}
                    chatId={chat.id}
                    delivery={data.delivery}
                    channel={data.bots.find((bot) => bot.id === chat.lead_id)?.transport === 'api' ? 'api' : 'grok'}
                    csrf={csrf}
                    onDone={() => setTick((n) => n + 1)}
                    tasks={tasks.filter((task) => task.chat_id === chat.id).map((task) => ({ id: task.id, goal: task.goal }))}
                  />
                ) : null}
                {project && data.bots.find((bot) => bot.id === chat.lead_id)?.transport === 'api' ? (
                  <ApiChat
                    key={`chat-${project.id}-${chat.id}-${chat.lead_id}`}
                    botId={chat.lead_id}
                    botName={chat.lead_name}
                    csrf={csrf}
                    projectId={project.id}
                    chatId={chat.id}
                    theme={theme}
                    avatarColor={leadBot?.avatar_color ?? null}
                    onDone={() => setTick((n) => n + 1)}
                    onLive={(event) => setLive({ event, at: Date.now() })}
                  />
                ) : null}
                <h3>Участники</h3>
                <ul className="plain">
                  {chat.members.map((member) => {
                    const bot = data.bots.find((item) => item.id === member.id)
                    return (
                      <li key={member.id} className="member-row">
                        {bot?.avatar_id ? (
                          <ChatAvatar
                            id={bot.avatar_id}
                            color={bot.avatar_color ?? null}
                            state={faceOf(member.id)}
                            size={28}
                            theme={theme}
                          />
                        ) : null}
                        {member.name}
                      </li>
                    )
                  })}
                </ul>
                <h3>Правила чата</h3>
                <p>{chat.rules.do}</p>
                <p className="sub">{chat.rules.dont}</p>
              </>
            ) : (
              <p className="sub">Чат не выбран</p>
            )}
          </aside>
        </div>
      </div>
      {secretsOn ? (
        <SecretsPanel csrf={csrf} bots={data.bots.map((bot) => ({ id: bot.id, name: bot.name }))} onClose={() => setSecretsOn(false)} />
      ) : null}
      {settingsOn && selected && project ? (
        <BotTools
          key={`${selected.id}:${project.id}`}
          bot={selected}
          project={project}
          csrf={csrf}
          onDone={() => setTick((n) => n + 1)}
          onClose={() => setSettingsOn(false)}
        />
      ) : null}
      {toast ? <p className="toast" data-testid="toast" role="status">{toast}</p> : null}
      {openProposal ? (
        <ProposalModal
          item={openProposal}
          botName={data.bots.find((bot) => bot.id === openProposal.bot_id)?.name ?? openProposal.bot_id}
          ownerName={data.owner.name}
          projectTitle={project?.title ?? openProposal.project_id}
          busy={busy}
          waiting={busy}
          notice={notice}
          canAsk={chats.some((row) => row.lead_id === openProposal.bot_id)}
          onClose={() => {
            setProposalId(null)
            setNotice(null)
          }}
          onApply={() => void actProposal('apply', openProposal)}
          onReject={() => void actProposal('reject', openProposal)}
          onRevert={() => void actProposal('revert', openProposal)}
          onAsk={() => void askBot(openProposal, 'update')}
          onWrite={() => void askBot(openProposal, 'write')}
        />
      ) : null}
      {listOpen && chat ? (
        <ProposalDrawer
          botName={data.bots.find((bot) => bot.id === chat.lead_id)?.name ?? chat.lead_name}
          items={threadItems}
          onClose={() => setListOpen(false)}
          onOpen={(id) => {
            setNotice(null)
            setProposalId(id)
            setListOpen(false)
          }}
        />
      ) : null}
      {openMr ? (
        <MergeModal
          key={`${openMr.id}:${openMr.updated_at}:${openMr.iterations.length}:${openMr.state}`}
          mr={openMr}
          chats={chats.map((item) => ({ id: item.id, title: item.title }))}
          busy={busy}
          onClose={() => setMergeId(null)}
          onDecide={(input) => void decide(input)}
          onSync={() => void synchronize()}
        />
      ) : null}
      {revertOpen ? (
        <div className="modal-bg" data-testid="revert-dialog">
          <div className="merge-dialog" role="dialog" aria-modal="true" aria-labelledby="revert-title">
            <h2 id="revert-title">Откатить</h2>
            <p>Откат тоже требует да владельца.</p>
            <div className="merge-actions">
              <button type="button" className="btn" onClick={() => setRevertOpen(false)}>Закрыть</button>
              <button type="button" className="btn primary" data-testid="revert-yes" disabled={busy} onClick={() => void confirmRevert()}>
                Да, откатить
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
