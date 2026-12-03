/**
 * FILE: apps/web/src/ui/setup-wizard.tsx
 * НАЗНАЧЕНИЕ: мастер v2. Пять шагов, необязательный первый проект и финал.
 * ВХОД: GET /api/setup. ВЫХОД: POST /api/setup или POST /api/setup/project.
 * Пульт открывается кнопкой «Открыть пульт», сам переход не происходит.
 * Узкий экран (< 720 px) сжимает рейл в полосу точек. Enter идёт на основную кнопку, кроме ящика и поля ключа.
 */

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import {
  ArrowPathIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  FolderIcon,
  InformationCircleIcon,
  LockClosedIcon,
  MoonIcon,
  PlusIcon,
  RocketLaunchIcon,
  SignalSlashIcon,
  SunIcon,
} from '@heroicons/react/24/outline'
import { followPointer } from '../avatars/tinybots-avatar.js'
import { Accordion, AccordionContent, AccordionTrigger } from '@/components/ui/accordion'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Toaster } from '@/components/ui/sonner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleItem } from '@/components/ui/toggle-group'
import { TooltipProvider } from '@/components/ui/tooltip'
import '../wizard.css'
import '../wizard-motion.css'
import { BotAvatar } from './bot-avatar'
import { PROVIDER_LABEL } from './bot-presets'
import { TeamStep } from './setup-bots'
import { KeysStep, type KeyId, type KeyState, type ModelCatalog } from './setup-keys'
import {
  EXTRA_PROBLEMS,
  KNOWN,
  buildConfig,
  buildProjectPatch,
  autoBotId,
  emptyBot,
  emptyForm,
  finalizeBots,
  finishManualBotId,
  hasApiBot,
  isProbe,
  isSetup,
  previewYaml,
  projectFolderOk,
  readError,
  safeTarget,
  slugify,
  validate,
  withExtraOpen,
  withStepDefaults,
  type BotForm,
  type Form,
  type SetupInfo,
} from './setup-model'

const VIEWS: Record<string, { title: string; hint: string; heading: string; desc: string }> = {
  hello: { title: 'Знакомство', hint: 'Как к вам обращаться', heading: 'Привет! Соберём команду', desc: 'Пара вопросов — и боты готовы к работе. Всё можно поменять потом в настройках.' },
  keys: { title: 'Ключи', hint: 'Провайдеры моделей', heading: 'Ключи провайдеров', desc: 'Отметьте, какими моделями будете пользоваться, и вставьте ключ. Можно без ключей — тогда боты работают в Grok Bot.' },
  team: { title: 'Команда', hint: 'Боты и их роли', heading: 'Кто в команде', desc: 'Добавьте ботов. Начните с готовой роли — инструкции подставятся, а модель возьмём у провайдера с ключом.' },
  first_project: { title: 'Первый проект', hint: 'Настроить или пропустить', heading: 'Подготовим первый проект?', desc: 'Папка с файлами, доступ ботов к ней и общий чат. Можно сейчас, а можно потом из пульта — команда уже будет готова.' },
  project: { title: 'Название и папка', hint: '', heading: 'Где работаем', desc: 'Назовите проект и укажите папку с файлами. Папку проверим сами.' },
  access: { title: 'Доступ к папке', hint: '', heading: 'Что можно ботам в папке', desc: 'Только для ботов со своим API. Доступ относится к этому проекту и меняется потом в его настройках.' },
  chat: { title: 'Чат проекта', hint: '', heading: 'Чат проекта', desc: 'Здесь вы и боты договариваетесь по проекту. Можно оставить как есть.' },
  review: { title: 'Сводка', hint: 'Проверить и собрать', heading: 'Всё верно?', desc: 'Проверьте и соберите команду. Любой пункт можно поправить.' },
}

const MAIN = ['hello', 'keys', 'team', 'first_project', 'review']
const GROUP = new Set(['project', 'access', 'chat'])

const BEFORE = ['hello', 'keys', 'team']
const GROUP_ORDER = ['first_project', 'project', 'access', 'chat']

function stepNumber(id: string): number | null {
  if (id === 'hello') return 1
  if (id === 'keys') return 2
  if (id === 'team') return 3
  if (id === 'first_project') return 4
  if (id === 'review') return 5
  return null
}

/** Как в прототипе: на первом шаге пять пунктов и ceil(5 × 0,5) = 3 минуты. */
function minutesLeft(stepId: string, form: Form): number {
  const subs = form.firstProject === 'setup' ? ['project', ...(hasApiBot(form) ? ['access'] : []), 'chat'] : []
  const order = ['hello', 'keys', 'team', 'first_project', ...subs, 'review']
  const at = order.indexOf(stepId)
  const remain = order.length - (at >= 0 ? at : 0)
  return Math.max(1, Math.ceil(remain * 0.5))
}

/** Кнопка «Открыть демо» — только если цель и есть демо-набор, не «файла ещё нет». */
function projectKicker(id: string, form: Form): string | null {
  const order = ['project', ...(hasApiBot(form) ? ['access'] : []), 'chat']
  const at = order.indexOf(id)
  if (at < 0) return null
  return `Подготовка первого проекта · необязательно · ${at + 1} из ${order.length}`
}

function groupClass(stepId: string | undefined, first: Form['firstProject']): string {
  const inside = stepId === 'first_project' || GROUP.has(stepId ?? '')
  return `wz-rail-group${inside ? ' is-on' : ''}${first === 'skip' ? ' is-skipped' : ''}`
}

function demoBuild(info: SetupInfo): boolean {
  const target = info.target.split('\\').join('/')
  return target === 'demo' || target.startsWith('demo/') || target === 'config.example.yaml'
}

function mainNumber(id: string): number {
  if (GROUP.has(id)) {
    return 4
  }
  const at = MAIN.indexOf(id)
  return at >= 0 ? at + 1 : 1
}

function storedTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem('tb-wizard-theme')
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Хранилища нет — ниже тема системы.
  }
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark'
  return 'light'
}

function toolsLabel(level: BotForm['projectTools']): string {
  if (level === 'read') return 'чтение'
  if (level === 'propose') return 'чтение и правки'
  return 'выключен'
}

export function SetupWizard() {
  const projectOnly = new URLSearchParams(window.location.search).get('step') === 'project'
  const [info, setInfo] = useState<SetupInfo | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const [form, setForm] = useState<Form>(emptyForm)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sheet, setSheet] = useState<number | null>(null)
  const [avatarOpen, setAvatarOpen] = useState(false)
  const [phase, setPhase] = useState<'edit' | 'final'>('edit')
  const [returnTo, setReturnTo] = useState<'review' | 'team' | null>(null)
  const [enabled, setEnabled] = useState<Record<KeyId, boolean>>({ deepseek: true, qwen: false, xai: false, other: false })
  const [keyStatus, setKeyStatus] = useState<Record<KeyId, KeyState>>({ deepseek: 'idle', qwen: 'idle', xai: 'idle', other: 'idle' })
  const [catalog, setCatalog] = useState<Partial<Record<KeyId, ModelCatalog>>>({})
  const [theme, setTheme] = useState<'light' | 'dark'>(storedTheme)
  const [layer, setLayer] = useState<HTMLDivElement | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const railNav = useRef<HTMLElement>(null)
  const [railFill, setRailFill] = useState(0)
  const lastSheet = useRef(0)
  const probeGen = useRef(0)
  const seen = useRef(new Set<string>())

  useEffect(() => followPointer(document), [])

  useLayoutEffect(() => {
    const root = railNav.current
    if (!root) return
    const line = root.querySelector('.wz-rail-line')
    const dot = root.querySelector('[aria-current="step"] .wz-dot')
    if (!(line instanceof HTMLElement) || !(dot instanceof HTMLElement)) return
    const lr = line.getBoundingClientRect()
    const tr = dot.getBoundingClientRect()
    const next = lr.height ? Math.min(1, Math.max(0, (tr.top + tr.height / 2 - lr.top) / lr.height)) : 0
    setRailFill(next)
  }, [index, phase, info, form.firstProject, form.bots])

  useEffect(() => {
    const saved = localStorage.getItem('tb-wizard-theme')
    if (saved === 'light' || saved === 'dark') {
      setTheme(saved)
      return
    }
    setTheme(window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  }, [])

  useEffect(() => {
    localStorage.setItem('tb-wizard-theme', theme)
  }, [theme])

  useEffect(() => {
    let cancelled = false
    setLoadError(null)
    setInfo(null)
    fetch('/api/setup', { cache: 'no-store' })
      .then(async (res) => {
        const body: unknown = await res.json()
        if (cancelled) return
        if (!isSetup(body) || body.steps.length === 0 || body.steps.some((step) => !KNOWN.has(step.id))) {
          setLoadError('Мастер не ответил')
          return
        }
        setInfo(body)
        if (!projectOnly) {
          return
        }
        const launcher = await fetch('/api/launcher', { cache: 'no-store' })
        const view: unknown = await launcher.json()
        if (cancelled) return
        if (!launcher.ok || !view || typeof view !== 'object' || !Array.isArray((view as { bots?: unknown }).bots)) {
          setLoadError('Мастер не ответил')
          return
        }
        const row = view as { owner?: { name?: string }; bots: Array<Record<string, unknown>> }
        const bots: BotForm[] = row.bots.map((bot) => {
          const tools = bot.project_tools === 'read' || bot.project_tools === 'propose' ? bot.project_tools : 'off'
          return {
            ...emptyBot(),
            name: String(bot.name ?? ''),
            role: String(bot.role ?? ''),
            id: String(bot.id ?? ''),
            idTouched: true,
            api: bot.transport === 'api',
            provider: typeof bot.provider === 'string' ? bot.provider : 'deepseek',
            model: typeof bot.model === 'string' ? bot.model : '',
            instructions: bot.transport === 'api' ? 'уже в конфиге' : '',
            projectTools: tools,
            applyMode: bot.apply_mode === 'git' ? 'git' as const : 'files' as const,
          }
        })
        const at = body.steps.findIndex((step) => step.id === 'project')
        setForm((prev) => withStepDefaults('project', withStepDefaults('team', {
          ...prev,
          ownerName: row.owner?.name || prev.ownerName || 'владелец',
          firstProject: 'setup',
          bots: bots.length > 0 ? bots : prev.bots,
          chatTitle: 'Общий',
          chatId: slugify('Общий', 'chat'),
        })))
        if (at >= 0) {
          setIndex(at)
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError('Мастер не ответил')
      })
    return () => { cancelled = true }
  }, [projectOnly, reloadKey])

  const step = info?.steps[index]
  useEffect(() => { heading.current?.focus() }, [index, phase])
  useEffect(() => {
    if (step) {
      seen.current.add(step.id)
    }
    if (sheet !== null) {
      lastSheet.current = sheet
    }
  }, [step, sheet])

  useEffect(() => {
    if (step?.id !== 'project' || !info) {
      return
    }
    const pathValue = form.sourcePath.trim()
    if (!projectFolderOk(pathValue)) {
      return
    }
    const timer = window.setTimeout(() => { void checkSource(pathValue) }, 600)
    return () => window.clearTimeout(timer)
  }, [form.sourcePath, step?.id, info])

  function updateBot(botIndex: number, patch: Partial<BotForm>, touchId = false) {
    setForm((prev) => ({
      ...prev,
      bots: prev.bots.map((bot, i) => {
        if (i !== botIndex) return bot
        const next = { ...bot, ...patch }
        if (touchId) next.idTouched = true
        if (patch.name !== undefined && !next.idTouched) {
          const taken = new Set(prev.bots.flatMap((item, j) => (j === i || item.id.trim().length === 0 ? [] : [item.id.trim()])))
          next.id = autoBotId(next.name, i, taken)
        }
        return next
      }),
    }))
  }

  function commitBotId(botIndex: number) {
    setForm((prev) => ({
      ...prev,
      bots: prev.bots.map((bot, i) => (i === botIndex ? { ...bot, id: finishManualBotId(bot.id), idTouched: true } : bot)),
    }))
  }

  function writeBot(botIndex: number, recipe: (bot: BotForm) => BotForm) {
    setForm((prev) => ({ ...prev, bots: prev.bots.map((bot, i) => (i === botIndex ? recipe(bot) : bot)) }))
  }

  function goId(id: string) {
    if (!info) return
    const at = info.steps.findIndex((item) => item.id === id)
    if (at >= 0) setIndex(at)
  }

  function nextId(id: string, current: Form): string {
    if (!info) return 'review'
    const order = info.steps.map((item) => item.id)
    let cursor = order.indexOf(id)
    while (cursor < order.length - 1) {
      cursor += 1
      const candidate = order[cursor] ?? 'review'
      if (candidate === 'access' && !hasApiBot(current)) continue
      if (current.firstProject === 'skip' && GROUP.has(candidate)) continue
      return candidate
    }
    return 'review'
  }

  function goNext(target?: string) {
    if (!step || busy || !info) return
    let current = step.id === 'team' ? { ...form, bots: finalizeBots(form.bots) } : form
    if (step.id === 'first_project' && target === 'project') {
      current = { ...current, firstProject: 'setup' }
    }
    if (step.id === 'first_project' && target === 'review') {
      current = { ...current, firstProject: 'skip' }
    }
    const problem = validate(step.id, current)
    if (problem) {
      setForm(EXTRA_PROBLEMS.has(problem) ? withExtraOpen(current) : current)
      setError(problem)
      if (step.id === 'team') setSheet(lastSheet.current)
      return
    }
    setError(null)
    setAvatarOpen(false)
    setSheet(null)
    let filled = withStepDefaults(step.id, current)
    if (step.id === 'team' || step.id === 'project') {
      filled = withStepDefaults('project', withStepDefaults('team', filled))
    }
    if (step.id === 'project' && filled.chatTitle.trim().length === 0) {
      filled = { ...filled, chatTitle: 'Общий', chatId: filled.chatIdTouched ? filled.chatId : slugify('Общий', 'chat') }
    }
    setForm(filled)
    if (returnTo === 'review' && step.id !== 'review' && step.id !== 'first_project') {
      setReturnTo(null)
      goId('review')
      return
    }
    if (returnTo === 'team' && step.id === 'keys') {
      setReturnTo(null)
      goId('team')
      return
    }
    goId(target ?? nextId(step.id, filled))
  }

  async function checkSource(pathValue = form.sourcePath.trim()) {
    if (!info) return
    if (!projectFolderOk(pathValue)) {
      setError('Укажите папку проекта')
      setForm((prev) => ({ ...prev, probe: null }))
      return
    }
    const gen = probeGen.current + 1
    probeGen.current = gen
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/setup/source?path=${encodeURIComponent(pathValue)}`, {
        cache: 'no-store',
        headers: { 'X-CSRF-Token': info.csrf },
      })
      const body: unknown = await res.json()
      if (gen !== probeGen.current) {
        return
      }
      if (!isProbe(body)) {
        setError('Проверка пути не ответила')
        setForm((prev) => ({ ...prev, probe: null }))
        return
      }
      if (!body.ok) {
        setError(body.reason)
        setForm((prev) => ({ ...prev, probe: null }))
        return
      }
      setForm((prev) => (prev.sourcePath.trim() === pathValue ? { ...prev, probe: { path: pathValue, git: body.git, warning: body.warning } } : prev))
    } catch {
      if (gen !== probeGen.current) {
        return
      }
      setError('Проверка пути не ответила')
    } finally {
      if (gen === probeGen.current) {
        setBusy(false)
      }
    }
  }

  async function save() {
    if (!info || busy) return
    const prepared = withStepDefaults('project', withStepDefaults('team', { ...form, bots: finalizeBots(form.bots) }))
    if (projectOnly) {
      const patch = buildProjectPatch(prepared)
      if (!patch.ok) {
        setError(patch.reason)
        return
      }
      setBusy(true)
      setError(null)
      setPhase('final')
      try {
        const res = await fetch('/api/setup/project', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': info.csrf },
          body: JSON.stringify({ project: patch.project, bots: patch.bots }),
        })
        const body: unknown = await res.json()
        if (!res.ok) {
          setPhase('edit')
          setError(readError(body))
          return
        }
      } catch {
        setPhase('edit')
        setError('Запись не прошла')
      } finally {
        setBusy(false)
      }
      return
    }
    const problem = validate('review', prepared) ?? validate('team', prepared) ?? validate('hello', prepared)
      ?? (prepared.firstProject === 'skip' ? null : validate('project', prepared) ?? validate('chat', prepared))
    if (problem) {
      setForm(EXTRA_PROBLEMS.has(problem) ? withExtraOpen(prepared) : prepared)
      setError(problem)
      return
    }
    if (!info.writable) {
      setError('Этот файл мастер не перезаписывает.')
      return
    }
    if (info.exists && prepared.firstProject !== 'skip' && !form.confirmOverwrite && !projectOnly) {
      setError('Файл уже есть. Отметьте замену, иначе он останется как был.')
      return
    }
    if (info.exists && !form.confirmOverwrite) {
      setError('Файл уже есть. Отметьте замену, иначе он останется как был.')
      return
    }
    const built = buildConfig(prepared)
    if (!built.ok) {
      setError(built.reason)
      return
    }
    setBusy(true)
    setError(null)
    setPhase('final')
    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': info.csrf },
        body: JSON.stringify({ confirm_overwrite: form.confirmOverwrite, config: built.config }),
      })
      const body: unknown = await res.json()
      if (!res.ok) {
        setPhase('edit')
        setError(readError(body))
        return
      }
      setForm(prepared)
    } catch {
      setPhase('edit')
      setError('Запись не прошла')
    } finally {
      setBusy(false)
    }
  }

  function onWizardKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (target.closest('textarea, summary, button, a, select, [data-testid="bot-sheet"], [data-testid^="key-input-"]')) return
    if (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio')) return
    if (avatarOpen || sheet !== null) return
    event.preventDefault()
    if (step?.id === 'review') void save()
    else if (step?.id === 'first_project') goNext('project')
    else goNext()
  }

  const pathValue = form.sourcePath.trim()
  const probe = form.probe && form.probe.path === pathValue ? form.probe : null
  const view = VIEWS[step?.id ?? 'hello'] ?? VIEWS.hello
  const skipped = form.firstProject === 'skip'
  const preparedPreview = withStepDefaults('project', withStepDefaults('team', { ...form, bots: finalizeBots(form.bots) }))
  const preview = step?.id === 'review' ? buildConfig(preparedPreview) : null
  const keyReady = (provider: string) => {
    if (provider === 'deepseek' || provider === 'qwen' || provider === 'xai' || provider === 'other') {
      return keyStatus[provider] === 'saved'
    }
    return false
  }
  const anyKey = (Object.keys(keyStatus) as KeyId[]).some((id) => keyStatus[id] === 'saved')
  const teamBlocked = step?.id === 'team' && form.bots.length === 0
  const projectBlocked = step?.id === 'project' && !probe
  const saveBlocked = Boolean(info?.exists && !form.confirmOverwrite) || busy || !info?.writable
  const primaryLabel = returnTo === 'review' && step?.id !== 'review' && step?.id !== 'first_project'
    ? 'К сводке'
    : returnTo === 'team' && step?.id === 'keys'
      ? 'К команде'
      : step?.id === 'hello' ? 'Начнём'
        : step?.id === 'first_project' ? 'Настроить проект'
          : step?.id === 'chat' ? 'К сводке'
            : 'Дальше'
  const live = phase === 'final' ? 'Команда собрана' : step ? `Шаг ${mainNumber(step.id)} из 5: ${view?.heading}` : ''
  const railSteps = info?.steps.filter((item) => !projectOnly || item.id === 'project' || item.id === 'access' || item.id === 'chat' || item.id === 'review') ?? []

    function railState(id: string): 'done' | 'on' | 'todo' | 'skip' {
    if (step?.id === id) return 'on'
    const sub = GROUP.has(id)
    const teamKnown = seen.current.has('team') || (info ? info.steps.findIndex((item) => item.id === 'team') < index : false)
    if (sub && form.firstProject !== 'setup') return 'skip'
    if (id === 'access' && form.firstProject === 'setup' && teamKnown && !hasApiBot(form)) return 'skip'
    if (skipped && id === 'first_project') {
      const at = info?.steps.findIndex((item) => item.id === id) ?? -1
      if (at >= 0 && at < index) return 'done'
    }
    if (seen.current.has(id) && info) {
      const at = info.steps.findIndex((item) => item.id === id)
      if (at >= 0 && at < index) return 'done'
    }
    if (info) {
      const at = info.steps.findIndex((item) => item.id === id)
      if (at >= 0 && at < index) return 'done'
    }
    return 'todo'
  }

  function railHint(id: string): string | undefined {
    if (GROUP.has(id)) {
      if (form.firstProject === 'skip') return 'пропущено — позже из пульта'
      if (form.firstProject !== 'setup') return 'после выбора выше'
      if (id === 'access' && !hasApiBot(form) && (seen.current.has('team') || index > 2)) return 'не нужен'
      return undefined
    }
    if (id === 'first_project' && form.firstProject === 'skip') return 'пропущено — позже из пульта'
    if (id === 'first_project' && form.firstProject === 'setup') return 'настраиваем'
    const hint = VIEWS[id]?.hint
    return hint ? hint : undefined
  }

  return (
    <TooltipProvider>
      <div className={theme === 'dark' ? 'tb-wizard dark' : 'tb-wizard'} onKeyDown={onWizardKey}>
        <header className="flex h-[60px] items-center justify-between gap-3 px-7 max-[719px]:px-3">
          <div className="flex items-center gap-2.5 text-sm">
            <img src="/icon.svg" alt="" width={28} height={28} className="size-7 shrink-0" data-testid="brand-mark" />
            <b>TinyBots</b>
            <span className="text-border" aria-hidden="true">|</span>
            <h1 className="text-sm font-medium text-muted-foreground">Настройка</h1>
          </div>
          <div className="flex items-center gap-2">
            {info ? <Badge>{safeTarget(info.target)} · {info.exists ? 'уже есть' : 'новый'}</Badge> : null}
            <Button variant="ghost" size="icon" data-testid="setup-theme" aria-label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'} onClick={() => setTheme((current) => current === 'dark' ? 'light' : 'dark')}>
              {theme === 'dark' ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />}
            </Button>
          </div>
        </header>
        <main className="flex min-h-0 flex-1 flex-col px-6 pb-6 max-[719px]:px-3" data-testid="setup-wizard">
          <div className="wz-shell">
            <aside className="wz-rail">
              <div className="px-2 pb-3.5">
                <span className="text-[11px] font-bold tracking-wide text-muted-foreground uppercase">Шаг {step ? mainNumber(step.id) : 1} из 5</span>
                <p className="text-xs text-muted-foreground" data-testid="setup-minutes">≈ {minutesLeft(step?.id ?? 'hello', form)} мин до запуска</p>
                <div className="wz-dots" aria-hidden="true">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <span key={n} className={n === (step ? mainNumber(step.id) : 1) ? 'on' : n < (step ? mainNumber(step.id) : 1) ? 'done' : undefined}>{n}</span>
                  ))}
                </div>
                <p className="wz-narrow mt-1 text-sm font-semibold">{view?.title}</p>
              </div>
              {info ? (
                <nav aria-label="Прогресс настройки" ref={railNav}>
                  <ol className="wz-steps" data-testid="setup-steps" data-steps={info.steps.length}>
                    <span className="wz-rail-line" aria-hidden="true"><span className="wz-rail-fill" style={{ '--p': String(railFill) } as CSSProperties} /></span>
                    {BEFORE.map((id) => {
                      const item = railSteps.find((row) => row.id === id)
                      if (!item) return null
                      return (
                        <RailItem key={id} id={id} num={stepNumber(id)} title={VIEWS[id]?.title ?? item.title} hint={railHint(id)} state={railState(id)} onPick={() => { setReturnTo(null); goId(id) }} />
                      )
                    })}
                    {GROUP_ORDER.some((id) => railSteps.some((row) => row.id === id)) ? (
                      <li key="group" className={groupClass(step?.id, form.firstProject)} role="group" aria-labelledby="rail-project">
                        <p id="rail-project" className="wz-grp"><FolderIcon className="size-3" /> <span>Подготовка первого проекта</span> <em>необязательно</em></p>
                        <ol className="wz-steps-in">
                          {GROUP_ORDER.map((id) => {
                            const item = railSteps.find((row) => row.id === id)
                            if (!item) return null
                            const sub = id !== 'first_project'
                            return (
                              <RailItem key={id} id={id} num={sub ? null : stepNumber(id)} title={VIEWS[id]?.title ?? item.title} hint={railHint(id)} state={railState(id)} sub={sub} onPick={() => { setReturnTo(null); goId(id) }} />
                            )
                          })}
                        </ol>
                      </li>
                    ) : null}
                    {railSteps.filter((item) => item.id === 'review').map((item) => (
                      <RailItem key={item.id} id={item.id} num={5} title={VIEWS.review.title} hint={railHint(item.id)} state={railState(item.id)} onPick={() => { setReturnTo(null); goId(item.id) }} />
                    ))}
                  </ol>
                </nav>
              ) : null}
              <p className="wz-rail-foot mt-auto flex items-start gap-1.5 px-2 pt-3 text-[11.5px] text-muted-foreground"><LockClosedIcon className="mt-0.5 size-3.5" /> Ключи хранятся только в «Ключах» лаунчера. В config.yaml пишется имя переменной.</p>
            </aside>
            <Card className="h-full min-h-0">
              <Progress value={step ? (mainNumber(step.id) / 5) * 100 : 8} />
              {phase === 'final' ? (
                <FinalScene form={form} busy={busy} skipped={skipped || projectOnly && false} projectOnly={projectOnly} missing={form.bots.filter((bot) => bot.api && !keyReady(bot.provider)).map((bot) => PROVIDER_LABEL[bot.provider] ?? bot.provider)} />
              ) : (
                <>
                  <CardHeader>
                    {projectKicker(step?.id ?? '', form) ? <p className="mb-1 flex items-center gap-1 text-xs font-semibold text-primary"><FolderIcon className="size-3.5" /> {projectKicker(step?.id ?? '', form)}</p> : null}
                    <CardTitle tabIndex={-1} ref={heading}>{view?.heading}</CardTitle>
                    <CardDescription>{view?.desc}</CardDescription>
                  </CardHeader>
                  <CardContent className="min-h-0 overflow-hidden">
                    <ScrollArea className="min-h-0 flex-1">
                      {loadError ? (
                        <Empty
                          title="Мастер не ответил"
                          text="Лаунчер не отдал настройки. Проверьте, что он запущен, и попробуйте ещё раз."
                          icon={<SignalSlashIcon className="size-8 text-destructive" />}
                        >
                          <div className="mt-2 flex gap-2">
                            <Button onClick={() => setReloadKey((value) => value + 1)}><ArrowPathIcon className="size-4" /> Повторить</Button>
                            <Button variant="outline" asChild><a href="/?demo=1" data-testid="open-demo">Открыть демо</a></Button>
                          </div>
                          <p className="wz-mono text-xs text-muted-foreground">GET /api/setup · нет ответа</p>
                        </Empty>
                      ) : null}
                      {!info && !loadError ? (
                        <div className="flex flex-col gap-3" data-testid="setup-loading">
                          <Skeleton className="h-7 w-48" />
                          <Skeleton className="h-4 w-full" />
                          <Skeleton className="h-24 w-full" />
                          <p className="text-sm text-muted-foreground">Загружаем мастер…</p>
                        </div>
                      ) : null}
                      {info && demoBuild(info) ? <p className="mb-3"><Button variant="outline" asChild><a href="/?demo=1" data-testid="open-demo">Открыть демо</a></Button></p> : null}
                      {info && step?.id === 'hello' ? <Hello form={form} setForm={setForm} info={info} error={error} /> : null}
                      {info && step?.id === 'keys' ? (
                        <KeysStep
                          csrf={info.csrf}
                          enabled={enabled}
                          setEnabled={(id, on) => setEnabled((prev) => ({ ...prev, [id]: on }))}
                          status={keyStatus}
                          setStatus={(id, next) => setKeyStatus((prev) => ({ ...prev, [id]: next }))}
                          otherBaseUrl={form.otherBaseUrl}
                          otherKeyEnv={form.otherKeyEnv}
                          setOther={(patch) => setForm((prev) => ({ ...prev, ...patch }))}
                          catalog={catalog}
                          onCatalog={(id, next) => setCatalog((prev) => ({ ...prev, [id]: next }))}
                        />
                      ) : null}
                      {info && step?.id === 'team' ? (
                        <TeamStep
                          form={form}
                          sheet={sheet}
                          setSheet={setSheet}
                          avatarOpen={avatarOpen}
                          setAvatarOpen={setAvatarOpen}
                          layer={layer}
                          setForm={setForm}
                          updateBot={updateBot}
                          writeBot={writeBot}
                          commitBotId={commitBotId}
                          idError={error}
                          keyReady={keyReady}
                          catalog={catalog}
                          onAddKey={(provider) => {
                            if (provider === 'deepseek' || provider === 'qwen' || provider === 'xai' || provider === 'other') {
                              setEnabled((prev) => ({ ...prev, [provider]: true }))
                            }
                            setReturnTo('team')
                            setSheet(null)
                            goId('keys')
                          }}
                        />
                      ) : null}
                      {info && step?.id === 'first_project' ? <Fork picked={form.firstProject} api={hasApiBot(form)} onSetup={() => goNext('project')} onSkip={() => goNext('review')} /> : null}
                      {info && step?.id === 'project' ? (
                        <ProjectStep form={form} setForm={setForm} probe={probe} busy={busy} onCheck={() => void checkSource()} />
                      ) : null}
                      {info && step?.id === 'access' ? <AccessStep form={form} probe={probe} updateBot={updateBot} setForm={setForm} /> : null}
                      {info && step?.id === 'chat' ? <ChatStep form={form} setForm={setForm} /> : null}
                      {info && step?.id === 'review' ? (
                        <ReviewStep
                          form={form}
                          setForm={setForm}
                          info={info}
                          preview={preview?.ok ? previewYaml(preview.config, skipped) : null}
                          keyReady={keyReady}
                          onEdit={(id) => { setReturnTo('review'); goId(id) }}
                          projectOnly={projectOnly}
                        />
                      ) : null}
                    </ScrollArea>
                  </CardContent>
                  {error ? <p className="px-7 pb-2 text-sm font-semibold text-destructive" data-testid="setup-error" role="alert" tabIndex={-1}>{error}</p> : null}
                  <CardFooter>
                    {index > 0 && !projectOnly ? <Button variant="outline" data-testid="setup-back" onClick={() => { setError(null); setAvatarOpen(false); setSheet(null); setIndex((current) => current - 1) }}><ChevronLeftIcon className="size-4" /> Назад</Button> : <span />}
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-muted-foreground"><kbd className="rounded border border-border border-b-2 bg-muted px-1.5 py-0.5 font-mono text-[11px]">Enter</kbd> дальше</span>
                      {step?.id === 'keys' && !anyKey ? <Button variant="ghost" onClick={() => goNext()}>Пропустить, без ключей</Button> : null}
                      {step?.id === 'first_project' ? <Button variant="ghost" data-testid="first-project-skip" onClick={() => goNext('review')}>Пропустить, сделаю позже</Button> : null}
                      {step?.id === 'review' ? (
                        <Button data-testid="setup-save" disabled={saveBlocked} onClick={() => void save()}><RocketLaunchIcon className="size-4" /> Собрать команду</Button>
                      ) : (
                        <Button data-testid="setup-next" disabled={teamBlocked || projectBlocked} aria-disabled={teamBlocked || projectBlocked} onClick={() => goNext(step?.id === 'first_project' ? 'project' : undefined)}>{primaryLabel}<ChevronRightIcon className="size-4" /></Button>
                      )}
                    </div>
                  </CardFooter>
                </>
              )}
            </Card>
          </div>
          <div ref={setLayer} />
        </main>
        <p className="sr-only" aria-live="polite">{live}</p>
        <Toaster />
      </div>
    </TooltipProvider>
  )
}

function RailItem({ id, title, hint, state, sub, num, onPick }: { id: string; title: string; hint?: string; state: 'done' | 'on' | 'todo' | 'skip'; sub?: boolean; num: number | null; onPick: () => void }) {
  const disabled = state === 'todo' || state === 'skip'
  const mark = state === 'done'
    ? <CheckIcon className={sub ? 'size-2.5' : 'size-3.5'} />
    : state === 'skip'
      ? (sub ? null : '–')
      : num
  return (
    <li data-testid="setup-step" data-step={id} aria-current={state === 'on' ? 'step' : undefined} className={`wz-step wz-step-${state}${sub ? ' wz-step-sub' : ''}`}>
      <button type="button" className="wz-step-b" disabled={disabled} onClick={onPick}>
        <span className="wz-dot">
          {state === 'on' ? <span className="wz-dot-ring" /> : null}
          {mark}
        </span>
        <span className="flex min-w-0 flex-col">
          <b>{title}</b>
          {hint ? <small>{hint}</small> : null}
        </span>
      </button>
    </li>
  )
}

function Hello({ form, setForm, info, error }: { form: Form; setForm: (form: Form) => void; info: SetupInfo; error: string | null }) {
  const invalid = error === 'Напишите имя — так боты будут к вам обращаться'
  return (
    <div className="flex flex-col gap-3.5">
      <div className="wz-hello">
        <img src="/icon.svg" width={56} height={56} alt="" />
        <div className="min-w-0 flex-1">
          <h3>Лаунчер ботов на вашем компьютере</h3>
          <p>Ключи, команда и, если хотите, первый проект — по шагу на экран. Займёт около трёх минут.</p>
        </div>
        <div className="wz-hello-team" aria-hidden="true">
          <BotAvatar id="grape" color="violet" state="idle" size={44} />
          <BotAvatar id="mint" color="green" state="idle" size={44} />
          <BotAvatar id="sky" color="blue" state="idle" size={44} />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="owner-name">Как к вам обращаться</Label>
        <Input id="owner-name" data-testid="owner-name" value={form.ownerName} autoComplete="off" placeholder="Ваше имя" aria-invalid={invalid || undefined} aria-describedby={invalid ? 'owner-error' : undefined} onChange={(event) => setForm({ ...form, ownerName: event.target.value })} />
        {invalid ? <p id="owner-error" className="text-xs font-semibold text-destructive">Напишите имя — так боты будут к вам обращаться</p> : <p className="text-xs text-muted-foreground">Так боты будут обращаться к вам в чатах.</p>}
      </div>
      <Switch className="max-w-[640px]" data-testid="owner-confirms" checked={form.confirms} label="Ветки вливаются только после моего «мержи»" hint="Боты не мержат сами. Рекомендуем оставить включённым." onChange={(event) => setForm({ ...form, confirms: event.target.checked })} />
      {info.required ? <Alert className="max-w-[640px]" icon={<InformationCircleIcon className="size-4 text-[var(--info-foreground)]" />} title="Своего конфига ещё нет">В конце создадим {safeTarget(info.target)}. Всё можно поменять потом.</Alert> : <Alert className="max-w-[640px]" variant="warning" icon={<ExclamationTriangleIcon className="size-4" />} title="config.yaml уже есть">Мастер ничего не перезапишет без вашего согласия — спросим в конце, на «Сводке».</Alert>}
    </div>
  )
}

function Fork({ picked, api, onSetup, onSkip }: { picked: Form['firstProject']; api: boolean; onSetup: () => void; onSkip: () => void }) {
  const steps = ['Название и папка', ...(api ? ['Доступ ботов к папке'] : []), 'Чат проекта']
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-4 max-[719px]:grid-cols-1">
        <button type="button" data-testid="first-project-setup" className={picked === 'setup' ? 'flex flex-col gap-1 rounded-2xl border-2 border-primary bg-accent/40 p-5 text-left' : 'flex flex-col gap-1 rounded-2xl border border-primary/40 bg-card p-5 text-left'} onClick={onSetup}>
          <FolderIcon className="size-6 text-primary" />
          <b className="text-[17px]">Настроить первый проект</b>
          <small className="text-muted-foreground">≈ 1 минута · {steps.length} шага</small>
          <ul className="mt-2 flex list-none flex-col gap-1 p-0 text-[13px] text-muted-foreground">
            {steps.map((item) => <li key={item} className="flex items-center gap-1.5"><CheckIcon className="size-3.5 text-primary" />{item}</li>)}
          </ul>
          <span className="mt-2 inline-flex items-center gap-1 text-sm font-bold text-primary">Настроить <ChevronRightIcon className="size-4" /></span>
        </button>
        <button type="button" className="flex flex-col gap-1 rounded-2xl border border-border bg-card p-5 text-left" onClick={onSkip}>
          <ClockIcon className="size-6 text-muted-foreground" />
          <b className="text-[17px]">Пропустить, сделаю позже</b>
          <small className="text-muted-foreground">Сразу к сводке</small>
          <ul className="mt-2 flex list-none flex-col gap-1 p-0 text-[13px] text-muted-foreground">
            <li className="flex items-center gap-1.5"><CheckIcon className="size-3.5" />Команда и ключи сохранятся</li>
            <li className="flex items-center gap-1.5"><CheckIcon className="size-3.5" />Пульт откроется без проекта</li>
            <li className="flex items-center gap-1.5"><PlusIcon className="size-3.5" />Добавить: «+» в рейле проектов</li>
          </ul>
          <span className="mt-2 inline-flex items-center gap-1 text-sm font-bold">К сводке <ChevronRightIcon className="size-4" /></span>
        </button>
      </div>
      <p className="flex gap-2 text-[13px] text-muted-foreground"><InformationCircleIcon className="size-4 shrink-0 text-primary" /> В пульте «+» откроет те же шаги и добавит проект в ваш config.yaml, не трогая команду и ключи.</p>
    </div>
  )
}

function ProjectStep({ form, setForm, probe, busy, onCheck }: { form: Form; setForm: (value: Form | ((prev: Form) => Form)) => void; probe: Form['probe']; busy: boolean; onCheck: () => void }) {
  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="project-title">Название проекта</Label>
        <Input id="project-title" data-testid="project-title" value={form.projectTitle} autoComplete="off" placeholder="Например, Сайт студии" onChange={(event) => setForm((prev) => ({ ...prev, projectTitle: event.target.value, projectId: prev.projectIdTouched ? prev.projectId : slugify(event.target.value, 'project') }))} />
        <p className="text-xs text-muted-foreground">id: <code className="wz-mono" data-testid="project-id">{form.projectId || '—'}</code> · собирается из названия</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="source-path">Папка проекта</Label>
        <Input id="source-path" className="wz-mono" data-testid="source-path" value={form.sourcePath} autoComplete="off" aria-invalid={probe === null && form.sourcePath.trim().length > 0 && !projectFolderOk(form.sourcePath.trim()) ? true : undefined} onChange={(event) => setForm((prev) => ({ ...prev, sourcePath: event.target.value, probe: null }))} onBlur={onCheck} />
        <div><Button variant="outline" size="sm" data-testid="source-check" disabled={busy} onClick={onCheck}>Проверить путь</Button></div>
        <p className="text-xs text-muted-foreground" role="status">
          {busy ? 'Смотрим папку…' : null}
          {probe?.git ? <span data-testid="git-ok">Папка найдена · есть git</span> : null}
          {probe && !probe.git && probe.warning ? <span data-testid="git-warning">{probe.warning}</span> : null}
        </p>
        <p className="text-xs text-muted-foreground">Любая папка, в том числе вне лаунчера. Проверяем сами, когда вы перестаёте печатать.</p>
      </div>
      {probe?.git ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="source-repo">Репозиторий GitHub · необязательно</Label>
          <Input id="source-repo" className="wz-mono" data-testid="source-repo" value={form.repo} autoComplete="off" placeholder="owner/name" onChange={(event) => setForm({ ...form, repo: event.target.value })} />
        </div>
      ) : null}
      <div className="wz-pair">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="project-lead">Главный в проекте</Label>
          <Select id="project-lead" data-testid="project-lead" value={form.lead} onChange={(event) => setForm({ ...form, lead: event.target.value })}>
            {form.bots.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
          </Select>
          <p className="text-xs text-muted-foreground">Раздаёт задачи и отвечает, если не позвали никого.</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="project-executor">Исполнитель мержа</Label>
          <Select id="project-executor" data-testid="project-executor" value={form.executor} onChange={(event) => setForm({ ...form, executor: event.target.value })}>
            {form.bots.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
          </Select>
        </div>
      </div>
    </div>
  )
}

function AccessStep({ form, probe, updateBot, setForm }: { form: Form; probe: Form['probe']; updateBot: (index: number, patch: Partial<BotForm>) => void; setForm: (form: Form) => void }) {
  return (
    <div className="flex flex-col gap-4">
      {form.bots.map((item, botIndex) => item.api ? (
        <div key={item.id || botIndex} className="flex flex-col gap-3" data-testid={`wizard-access-${botIndex}`}>
          <div className="flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-xl bg-accent">{item.avatarId ? <BotAvatar id={item.avatarId} color={item.avatarColor} state="idle" size={32} /> : null}</span>
            <div><b>{item.name}</b><p className="text-xs text-muted-foreground">{PROVIDER_LABEL[item.provider] ?? item.provider} · {toolsLabel(item.projectTools)}</p></div>
          </div>
          <ToggleGroup data-testid={`wiz-tools-${botIndex}`}>
            <ToggleItem name={`wiz-tools-${botIndex}`} data-testid={`wiz-tools-off-${botIndex}`} checked={item.projectTools === 'off'} onChange={() => updateBot(botIndex, { projectTools: 'off' })}>Выключен</ToggleItem>
            <ToggleItem name={`wiz-tools-${botIndex}`} data-testid={`wiz-tools-read-${botIndex}`} checked={item.projectTools === 'read'} onChange={() => updateBot(botIndex, { projectTools: 'read' })}>Чтение</ToggleItem>
            <ToggleItem name={`wiz-tools-${botIndex}`} data-testid={`wiz-tools-propose-${botIndex}`} checked={item.projectTools === 'propose'} onChange={() => updateBot(botIndex, { projectTools: 'propose' })}>Чтение и правки</ToggleItem>
          </ToggleGroup>
          {item.projectTools === 'propose' ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <b className="text-sm">Как применять правки</b>
              <ToggleGroup data-testid={`wiz-apply-${botIndex}`}>
                <ToggleItem name={`wiz-apply-${botIndex}`} data-testid={`wiz-apply-git-${botIndex}`} checked={item.applyMode === 'git'} disabled={!probe?.git} onChange={() => updateBot(botIndex, { applyMode: 'git' })}>Git-ветка {probe?.git ? <Badge variant="soft">реком.</Badge> : null}</ToggleItem>
                <ToggleItem name={`wiz-apply-${botIndex}`} data-testid={`wiz-apply-files-${botIndex}`} checked={item.applyMode === 'files'} onChange={() => updateBot(botIndex, { applyMode: 'files' })}>Снимок файлов</ToggleItem>
              </ToggleGroup>
            </div>
          ) : null}
        </div>
      ) : <p key={item.id || botIndex} className="text-[13px] text-muted-foreground" data-testid={`wizard-grok-${botIndex}`}>{item.name || 'Бот'} работает в Grok Bot — к папке доступа нет.</p>)}
      <Switch data-testid="respect-gitignore" checked={form.respectGitignore} label="Не читать файлы из .gitignore" onChange={(event) => setForm({ ...form, respectGitignore: event.target.checked })} />
      <Alert variant="warning" data-testid="tools-provider-warning" icon={<ExclamationTriangleIcon className="size-4" />} title="Прочитанные файлы уходят провайдеру модели">
        По вашему ключу и тратят токены. <code className="wz-mono">.env</code>, ключи, сертификаты и <code className="wz-mono">.git</code> бот не видит никогда.
      </Alert>
    </div>
  )
}

function ChatStep({ form, setForm }: { form: Form; setForm: (form: Form) => void }) {
  return (
    <div className="flex flex-col gap-3.5">
      <div className="wz-pair">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="chat-title">Название чата</Label>
          <Input id="chat-title" data-testid="chat-title" value={form.chatTitle} autoComplete="off" onChange={(event) => setForm({ ...form, chatTitle: event.target.value, chatId: form.chatIdTouched ? form.chatId : slugify(event.target.value, 'chat') })} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="chat-lead">Главный в чате</Label>
          <Select id="chat-lead" data-testid="chat-lead" value={form.chatLead} onChange={(event) => setForm({ ...form, chatLead: event.target.value })}>
            {form.bots.filter((item) => form.members.includes(item.id)).map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
          </Select>
        </div>
      </div>
      <fieldset className="flex flex-col gap-2 border-0 p-0">
        <legend className="text-[13px] font-semibold">Участники · {form.members.length} из {form.bots.length}</legend>
        {form.bots.map((item) => (
          <Checkbox key={item.id || item.name} checked={form.members.includes(item.id)} label={item.name || item.id} onChange={(event) => {
            const next = event.target.checked ? [...form.members, item.id] : form.members.filter((id) => id !== item.id)
            const chatLead = next.includes(form.chatLead) ? form.chatLead : (next[0] ?? form.chatLead)
            setForm({ ...form, members: next, chatLead })
          }} />
        ))}
      </fieldset>
      <div className="wz-pair">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="rules-do">Боты делают</Label>
          <Textarea id="rules-do" data-testid="rules-do" value={form.rulesDo} onChange={(event) => setForm({ ...form, rulesDo: event.target.value })} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="rules-dont">Боты не делают</Label>
          <Textarea id="rules-dont" data-testid="rules-dont" value={form.rulesDont} onChange={(event) => setForm({ ...form, rulesDont: event.target.value })} />
        </div>
      </div>
    </div>
  )
}

function ReviewStep({
  form,
  setForm,
  info,
  preview,
  keyReady,
  onEdit,
  projectOnly,
}: {
  form: Form
  setForm: (form: Form) => void
  info: SetupInfo
  preview: string | null
  keyReady: (provider: string) => boolean
  onEdit: (id: string) => void
  projectOnly: boolean
}) {
  const providers = [...new Set(form.bots.filter((bot) => bot.api).map((bot) => bot.provider))]
  return (
    <div className="flex flex-col gap-3">
      <section className="rounded-xl border border-border p-3">
        <div className="mb-2 flex items-center gap-2 text-xs font-bold tracking-wide text-muted-foreground uppercase">Команда <Button variant="link" className="ml-auto" onClick={() => onEdit('team')}>Изменить</Button></div>
        <div className="flex flex-wrap gap-1.5">
          {form.bots.map((item, index) => (
            <span key={item.id || index} className="inline-flex h-7 items-center gap-1.5 rounded-full bg-muted pr-2.5 pl-1 text-xs font-semibold">
              {item.avatarId ? <BotAvatar id={item.avatarId} color={item.avatarColor} state="idle" size={18} /> : null}
              {item.name || item.id} · {item.api ? item.model || 'модель' : 'Grok Bot'}
            </span>
          ))}
        </div>
      </section>
      <div className="grid grid-cols-2 gap-3 max-[719px]:grid-cols-1">
        <section className="rounded-xl border border-border p-3">
          <div className="mb-1 flex items-center text-xs font-bold tracking-wide text-muted-foreground uppercase">Вы <Button variant="link" className="ml-auto" onClick={() => onEdit('hello')}>Изменить</Button></div>
          <p>{form.ownerName || '—'}</p>
        </section>
        <section className="rounded-xl border border-border p-3">
          <div className="mb-1 flex items-center text-xs font-bold tracking-wide text-muted-foreground uppercase">Ключи <Button variant="link" className="ml-auto" onClick={() => onEdit('keys')}>Изменить</Button></div>
          {providers.length === 0 ? <p className="text-sm text-muted-foreground">Без ключей, боты в Grok Bot</p> : providers.map((provider) => (
            <p key={provider} className="text-sm">{PROVIDER_LABEL[provider] ?? provider} <Badge className={keyReady(provider) ? 'border-[var(--ok-border)] bg-[var(--ok-bg)] text-[var(--ok-foreground)]' : 'border-[var(--warn-bd)] bg-[var(--warn-bg)] text-[var(--warn-fg)]'}>{keyReady(provider) ? 'сохранён' : 'не задан — бот не ответит'}</Badge></p>
          ))}
        </section>
      </div>
      <section className={form.firstProject === 'skip' ? 'rounded-xl border border-dashed border-input p-3' : 'rounded-xl border border-border p-3'}>
        <div className="mb-1 flex items-center text-xs font-bold tracking-wide text-muted-foreground uppercase">
          Первый проект
          <Badge className="ml-2">{form.firstProject === 'skip' ? 'не настроен' : 'настроен'}</Badge>
          {form.firstProject === 'skip' ? <Button variant="link" className="ml-auto" onClick={() => onEdit('first_project')}>Настроить сейчас</Button> : <Button variant="link" className="ml-auto" onClick={() => onEdit('project')}>Изменить</Button>}
        </div>
        {form.firstProject === 'skip' ? <p className="text-sm text-muted-foreground">Пульт откроется без проекта. Добавьте его там кнопкой «+» в рейле проектов. Команда и ключи не изменятся.</p> : (
          <p className="text-sm">{form.projectTitle} · {form.sourcePath}{probeGit(form) ? ' · git' : ''}</p>
        )}
      </section>
      <Accordion>
        <AccordionTrigger>Экономия и доставка</AccordionTrigger>
        <AccordionContent>
          <div className="flex flex-col gap-3">
            <ToggleGroup>
              <ToggleItem name="reply" data-testid="reply-limit" checked={form.reply === 'short'} onChange={() => setForm({ ...form, reply: 'short' })}>Короткие</ToggleItem>
              <ToggleItem name="reply" checked={form.reply === 'long'} onChange={() => setForm({ ...form, reply: 'long' })}>Длинные</ToggleItem>
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">Длинные — только по просьбе.</p>
            <Label htmlFor="max-wakes">Будим на задачу</Label>
            <Input id="max-wakes" data-testid="max-wakes" value={form.wakes} inputMode="numeric" onChange={(event) => setForm({ ...form, wakes: event.target.value })} />
            <Label htmlFor="stale-hours">Записка устаревает</Label>
            <Input id="stale-hours" data-testid="stale-hours" value={form.stale} inputMode="decimal" onChange={(event) => setForm({ ...form, stale: event.target.value })} />
            <ToggleGroup>
              <ToggleItem name="delivery" checked={form.delivery === 'clipboard'} onChange={() => setForm({ ...form, delivery: 'clipboard' })}>Скопировать</ToggleItem>
              <ToggleItem name="delivery" data-testid="delivery-queue" checked={form.delivery === 'queue'} onChange={() => setForm({ ...form, delivery: 'queue' })}>Очередь в файлах</ToggleItem>
            </ToggleGroup>
          </div>
        </AccordionContent>
      </Accordion>
      <Accordion>
        <AccordionTrigger data-testid="setup-yaml-toggle">Показать config.yaml · ключей в файле нет</AccordionTrigger>
        <AccordionContent>
          {preview ? <pre className="wz-mono max-h-40 overflow-auto rounded-md bg-muted p-3 text-xs" data-testid="setup-config-preview">{preview}</pre> : null}
        </AccordionContent>
      </Accordion>
      {info.exists && !projectOnly ? (
        <Alert variant="warning" title="Файл уже есть">
          <Checkbox data-testid="confirm-overwrite" checked={form.confirmOverwrite} label="Заменить существующий config.yaml" onChange={(event) => setForm({ ...form, confirmOverwrite: event.target.checked })} />
          <p className="mt-1">Без отметки файл останется как был, а кнопка «Собрать команду» не сработает.</p>
        </Alert>
      ) : null}
      {!info.writable ? <p className="text-[13px] text-muted-foreground">Демо-файл мастер не перезаписывает.</p> : null}
    </div>
  )
}

function probeGit(form: Form): boolean {
  return Boolean(form.probe?.git && form.probe.path === form.sourcePath.trim())
}

function FinalScene({ form, busy, skipped, projectOnly, missing }: { form: Form; busy: boolean; skipped: boolean; projectOnly: boolean; missing: string[] }) {
  const names = form.bots.map((bot) => bot.name).filter((name) => name.length > 0)
  const noProject = skipped && !projectOnly
  return (
    <div className="wz-fin flex flex-1 flex-col items-center justify-center gap-3 px-8 py-10 text-center" data-run={busy ? '' : undefined} data-in={busy ? undefined : ''}>
      <img src="/icon.svg" alt="" width={120} height={120} />
      <h2 className="text-[28px] font-extrabold" tabIndex={-1}>{busy ? 'Собираем команду…' : 'Команда собрана!'}</h2>
      <p className="max-w-[520px] text-[15px] text-muted-foreground">
        {busy ? 'Записываем config.yaml и будим ботов.' : noProject ? `${names.join(', ')} готовы к работе.` : `${names.join(', ')} ждут вас в чате «${form.chatTitle || 'Общий'}».`}
      </p>
      {missing.length > 0 && !busy ? <p className="text-sm">Не хватает ключа {missing.join(', ')} — без него API-боты молчат.</p> : null}
      {noProject && !busy ? (
        <p className="flex max-w-[520px] gap-2 rounded-xl border border-dashed border-input bg-muted p-3 text-left text-sm text-muted-foreground">
          <FolderIcon className="size-4 text-primary" />
          <span><b className="text-foreground">Проект пока не настроен.</b> В пульте нажмите «+» в рейле проектов — откроются шаги «Первый проект».</span>
        </p>
      ) : null}
      {!busy ? (
        <div className="mt-3 flex gap-2">
          {missing.length > 0 ? <Button variant="outline" asChild><a href="/?secrets=1">Добавить ключ</a></Button> : null}
          {noProject ? <Button variant="outline" data-testid="final-add-project" asChild><a href="/setup?step=project"><PlusIcon className="size-4" /> Добавить проект</a></Button> : null}
          <Button size="lg" data-testid="setup-final" onClick={() => window.location.assign('/')}>Открыть пульт</Button>
        </div>
      ) : <p className="text-sm font-semibold text-muted-foreground">Пара секунд</p>}
    </div>
  )
}
