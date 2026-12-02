/**
 * FILE: apps/server/src/config/setup.ts
 * НАЗНАЧЕНИЕ: описание мастера и запись config.yaml.
 * ВХОД: корень, явный путь конфига, разобранное тело POST.
 * ВЫХОД: шаги для экрана или файл на диске. Куда писать, решает сервер, не тело запроса.
 * Схема zod проходит до mkdir и публикации файла.
 * Новый файл пишется во временный и появляется целиком через link: пустого config.yaml
 * на диске не остаётся, даже если процесс оборвался до публикации.
 * Повтор без confirm_overwrite получает 409, если на диске уже лежит непустой файл.
 * Пустой файл считаем незаписанным и заменяем.
 * Восьми шагов хватает на проход: потолок критерия — десять.
 */

import { randomBytes } from 'node:crypto'
import { link, mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { applyModeSchema, configSchema, idSchema, isApiBot, projectToolsSchema, type LauncherConfig } from '@tinybots/schema'
import { stringify } from 'yaml'
import type { ZodError } from 'zod'
import { z } from 'zod'
import { realpathSync } from 'node:fs'
import { dangerousRootReason } from '../tools/roots.js'
import { writeAtomic } from '../store/atomic.js'
import { staysInRoot } from './confine.js'
import { parseConfigText } from './load.js'
import { isBlankFile, resolveSetupTarget } from './setup-target.js'

export const SETUP_STEP_LIMIT = 10

export const SETUP_STEPS = [
  { id: 'hello', title: 'Знакомство' },
  { id: 'keys', title: 'Ключи' },
  { id: 'team', title: 'Команда' },
  { id: 'first_project', title: 'Первый проект', optional: true },
  { id: 'project', title: 'Название и папка', group: 'first_project', optional: true },
  { id: 'access', title: 'Доступ', group: 'first_project', optional: true, when: 'api' },
  { id: 'chat', title: 'Чат проекта', group: 'first_project', optional: true },
  { id: 'review', title: 'Сводка' },
] as const

const envelopeSchema = z.strictObject({
  confirm_overwrite: z.boolean().optional(),
  config: z.unknown(),
})

export type SetupReply = {
  status: 200 | 403 | 409 | 422
  body: Record<string, unknown>
}

function clip(reason: string): string {
  const oneLine = reason.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= 400) {
    return oneLine
  }
  return `${oneLine.slice(0, 400)}…`
}

function issueReason(error: ZodError): string {
  const issue = error.issues[0]
  if (!issue) {
    return 'конфиг не прошёл схему'
  }
  const joined = issue.path.map((part) => String(part)).join('.')
  if (joined.length === 0) {
    return clip(issue.message)
  }
  return clip(`${joined}: ${issue.message}`)
}

export function describeSetup(root: string, explicit: string | undefined, csrf: string): SetupReply {
  const target = resolveSetupTarget(root, explicit)
  if (!target.ok) {
    return { status: 422, body: { ok: false, reason: target.reason } }
  }
  return {
    status: 200,
    body: {
      ok: true,
      csrf,
      target: target.target,
      exists: target.exists,
      required: target.required,
      writable: target.writable,
      demo: target.demo,
      steps: SETUP_STEPS,
    },
  }
}

function toolsRootReason(launcherRoot: string, configDir: string, config: LauncherConfig): string | null {
  const armed = config.bots.filter((bot) => isApiBot(bot) && bot.project_tools !== 'off')
  if (armed.length === 0) {
    return null
  }
  let dataReal: string
  let launcherReal: string
  try {
    launcherReal = realpathSync(launcherRoot)
  } catch {
    return null
  }
  try {
    dataReal = realpathSync(path.isAbsolute(config.data_dir) ? config.data_dir : path.resolve(configDir, config.data_dir))
  } catch {
    dataReal = path.resolve(configDir, config.data_dir)
  }
  for (const project of config.projects) {
    if (project.allow_bot_tools !== true) {
      continue
    }
    const folder = project.source.files?.path
    if (!folder) {
      continue
    }
    const used = armed.some((bot) => bot.id === project.lead || project.chats.some((chat) => chat.members.includes(bot.id)))
    if (!used) {
      continue
    }
    let projectReal: string
    try {
      projectReal = realpathSync(path.isAbsolute(folder) ? folder : path.resolve(configDir, folder))
    } catch {
      continue
    }
    const reason = dangerousRootReason(projectReal, launcherReal, dataReal)
    if (reason) {
      return reason
    }
  }
  return null
}

export async function saveSetup(root: string, explicit: string | undefined, payload: unknown): Promise<SetupReply> {
  const envelope = envelopeSchema.safeParse(payload)
  if (!envelope.success) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: issueReason(envelope.error) } }
  }
  const parsed = configSchema.safeParse(envelope.data.config)
  if (!parsed.success) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: issueReason(parsed.error) } }
  }
  const target = resolveSetupTarget(root, explicit)
  if (!target.ok) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: target.reason } }
  }
  const toolsRoot = toolsRootReason(root, path.dirname(target.absolute), parsed.data)
  if (toolsRoot) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: toolsRoot } }
  }
  if (!target.writable || !staysInRoot(root, target.absolute)) {
    return { status: 403, body: { ok: false, error: 'demo_protected' } }
  }

  // Повторный разбор уже сериализованного текста: на диск не попадёт YAML, который схема не примет.
  const yamlText = stringify(parsed.data, { lineWidth: 100 })
  const text = yamlText.endsWith('\n') ? yamlText : `${yamlText}\n`
  const roundtrip = parseConfigText(text, target.target)
  if (!roundtrip.ok) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: roundtrip.reason } }
  }

  const overwrite = envelope.data.confirm_overwrite === true
  const blank = isBlankFile(target.absolute)
  try {
    await mkdir(path.dirname(target.absolute), { recursive: true })
    if (overwrite || blank) {
      await writeAtomic(target.absolute, text)
    } else {
      const placed = await placeNewFile(target.absolute, text)
      if (placed === 'exists') {
        return { status: 409, body: { ok: false, error: 'config_exists', file: target.target } }
      }
    }
  } catch {
    // Текст исключения может содержать абсолютный путь. Наружу его не отдаём.
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: 'не удалось записать файл' } }
  }
  return { status: 200, body: { ok: true, file: target.target } }
}

/**
 * Публикует новый файл целиком. Сначала текст во временном файле, потом link.
 * link падает, если цель уже есть, и пустой config.yaml при этом не создаётся.
 * afterTemp — крюк теста: бросить до link и убедиться, что цели нет.
 */
export async function placeNewFile(
  target: string,
  text: string,
  afterTemp?: () => Promise<void> | void,
): Promise<'created' | 'exists'> {
  const dir = path.dirname(target)
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${randomBytes(4).toString('hex')}.part`)
  try {
    await writeAtomic(tmp, text)
    if (afterTemp) {
      await afterTemp()
    }
    await link(tmp, target)
    return 'created'
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'EEXIST') {
      return 'exists'
    }
    throw error
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined)
  }
}

const botPatchSchema = z.strictObject({
  id: idSchema,
  project_tools: projectToolsSchema.optional(),
  apply_mode: applyModeSchema.optional(),
  executor_for_merge: z.boolean().optional(),
})

const appendSchema = z.strictObject({
  project: z.unknown(),
  bots: z.array(botPatchSchema).optional(),
})

/**
 * Дописывает один проект в уже лежащий config.yaml.
 * Владельца, экономию, доставку и ключи не трогает. Совпадение id — 409.
 */
export async function appendSetupProject(root: string, explicit: string | undefined, payload: unknown): Promise<SetupReply> {
  const envelope = appendSchema.safeParse(payload)
  if (!envelope.success) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: issueReason(envelope.error) } }
  }
  const target = resolveSetupTarget(root, explicit)
  if (!target.ok) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: target.reason } }
  }
  if (!target.writable || !staysInRoot(root, target.absolute)) {
    return { status: 403, body: { ok: false, error: 'demo_protected' } }
  }
  const loaded = parseConfigText(await readFile(target.absolute, 'utf8').catch(() => ''), target.target)
  if (!loaded.ok) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: loaded.reason } }
  }
  const patches = new Map((envelope.data.bots ?? []).map((item) => [item.id, item]))
  for (const patch of patches.values()) {
    const bot = loaded.config.bots.find((item) => item.id === patch.id)
    if (!bot) {
      return { status: 422, body: { ok: false, error: 'invalid_config', reason: 'бот не найден' } }
    }
    if (!isApiBot(bot) && (patch.project_tools !== undefined || patch.apply_mode !== undefined)) {
      return { status: 422, body: { ok: false, error: 'invalid_config', reason: 'у бота Grok нет project_tools' } }
    }
  }
  const freshId = (envelope.data.project as { id?: unknown }).id
  if (typeof freshId === 'string' && loaded.config.projects.some((item) => item.id === freshId)) {
    return { status: 409, body: { ok: false, error: 'project_exists' } }
  }
  const next: LauncherConfig = {
    ...loaded.config,
    bots: loaded.config.bots.map((bot) => {
      const patch = patches.get(bot.id)
      if (!patch || !isApiBot(bot)) {
        if (patch?.executor_for_merge === true && !isApiBot(bot)) {
          return { ...bot, executor_for_merge: true }
        }
        return bot
      }
      return {
        ...bot,
        ...(patch.project_tools ? { project_tools: patch.project_tools } : {}),
        ...(patch.apply_mode ? { apply_mode: patch.apply_mode } : {}),
        ...(patch.executor_for_merge ? { executor_for_merge: true } : {}),
      }
    }),
    projects: [...loaded.config.projects, envelope.data.project as LauncherConfig['projects'][number]],
  }
  const parsed = configSchema.safeParse(next)
  if (!parsed.success) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: issueReason(parsed.error) } }
  }
  const toolsRoot = toolsRootReason(root, path.dirname(target.absolute), parsed.data)
  if (toolsRoot) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: toolsRoot } }
  }
  const yamlText = stringify(parsed.data, { lineWidth: 100 })
  const text = yamlText.endsWith('\n') ? yamlText : `${yamlText}\n`
  const roundtrip = parseConfigText(text, target.target)
  if (!roundtrip.ok) {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: roundtrip.reason } }
  }
  try {
    await writeAtomic(target.absolute, text)
  } catch {
    return { status: 422, body: { ok: false, error: 'invalid_config', reason: 'не удалось записать файл' } }
  }
  return { status: 200, body: { ok: true, file: target.target } }
}
