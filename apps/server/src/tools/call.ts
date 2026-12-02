/**
 * FILE: apps/server/src/tools/call.ts
 * НАЗНАЧЕНИЕ: один вызов инструмента. Аргументы — недоверенный JSON, схема strict.
 * ВХОД: имя, строка аргументов и контекст хода. Лишнего поля project нет в схеме.
 * ВЫХОД: JSON для роли tool. Неизвестное имя и битые аргументы — ошибка, диск не меняется.
 * В журнал попадают имя, код и число байт. Пути и содержимое туда не пишутся.
 */

import { lstat, opendir } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { logSafe } from '../redact.js'
import { createProposal } from '../proposals/engine.js'
import {
  LIST_DIR_MAX,
  READ_CALL_MAX,
  READ_FILE_MAX,
  READ_LINES_MAX,
  SEARCH_BYTES_MAX,
  SEARCH_DIRS_MAX,
  SEARCH_FILES_MAX,
  SEARCH_LINE_MAX,
  SEARCH_MATCH_MAX,
  SEARCH_QUERY_MAX,
  SEARCH_QUERY_MIN,
} from './limits.js'
import { pathDenied, segmentDenied } from './names.js'
import { gitignoreDenies } from './gitignore.js'
import {
  readSandboxedFile,
  resolveToolPath,
  type SandboxContext,
  type SandboxHooks,
} from './sandbox.js'
import { countLines, listSymbols, looksBinary, sha256Hex } from './symbols.js'
import type { EngineHooks } from '../proposals/engine.js'

const listArgs = z.strictObject({ path: z.string() })
const readArgs = z.strictObject({
  path: z.string(),
  offset_line: z.number().int().min(1).optional(),
  max_lines: z.number().int().min(1).optional(),
  if_sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
})
const symbolArgs = z.strictObject({ path: z.string() })
const searchArgs = z.strictObject({
  query: z.string(),
  path: z.string().optional(),
})
const proposeArgs = z.strictObject({
  diff: z.string(),
  summary: z.string(),
})

export type ToolRunContext = {
  sandbox: SandboxContext
  level: 'read' | 'propose'
  projectId: string
  botId: string
  taskId?: string
  dataDir: string
  dataReal: string
  launcherCwd: string
  configReal: string | null
  respectGitignore: boolean
  projectReal: string
  now: Date
  hooks?: EngineHooks
  gitNotice?: string | null
  applyMode?: 'git' | 'files'
  /**
   * Память хода: какие строки этого пути уже ушли в ответ read_file.
   * unchanged только если запрошенный диапазон целиком покрыт при том же sha256.
   * list_symbols сюда не пишет.
   */
  reads?: Map<string, ReadMemo>
  /** Номер вызова инструмента в этом ходе, с 1. */
  readCall?: number
}

/** Уже отданный кусок файла. start и end — номера строк с 1, включительно. */
export type ReadMemo = {
  sha256: string
  ranges: Array<{ start: number; end: number; call: number }>
}

const KNOWN = new Set(['list_dir', 'read_file', 'search', 'list_symbols', 'propose_patch'])

function fail(error: string): string {
  return JSON.stringify({ ok: false, error })
}

/** Сигнал в opendir есть в Node 20, в установленных типах поля ещё нет. */
function dirOptions(signal?: AbortSignal): Parameters<typeof opendir>[1] {
  return signal ? { signal } as Parameters<typeof opendir>[1] : undefined
}

function isBinary(bytes: Buffer): boolean {
  return looksBinary(bytes)
}

async function listDir(ctx: ToolRunContext, rel: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) {
    throw new Error('tool_timeout')
  }
  const found = await resolveToolPath(ctx.sandbox, rel, 'dir')
  if (!found.ok) {
    return fail(found.reason)
  }
  const dir = await opendir(found.abs, dirOptions(signal))
  const entries: Array<{ name: string; kind: 'file' | 'dir' }> = []
  try {
    let seen = 0
    for await (const entry of dir) {
      if (signal?.aborted) {
        throw new Error('tool_timeout')
      }
      seen += 1
      if (seen > LIST_DIR_MAX) {
        return fail('слишком много записей')
      }
      const abs = path.join(found.abs, entry.name)
      let st: Awaited<ReturnType<typeof lstat>>
      try {
        st = await lstat(abs)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) {
        continue
      }
      const child = found.rel.length === 0 ? entry.name : `${found.rel}/${entry.name}`
      if (segmentDenied(entry.name) || pathDenied(child) || gitignoreDenies(ctx.sandbox.gitignore, child)) {
        continue
      }
      if (st.isDirectory()) {
        entries.push({ name: entry.name, kind: 'dir' })
        continue
      }
      if (!st.isFile() || st.nlink > 1) {
        continue
      }
      entries.push({ name: entry.name, kind: 'file' })
    }
  } catch (error) {
    if (signal?.aborted) {
      throw new Error('tool_timeout')
    }
    throw error
  } finally {
    await dir.close().catch(() => undefined)
  }
  return JSON.stringify({ ok: true, path: found.rel, entries })
}

function rememberSpan(ctx: ToolRunContext, rel: string, sha: string, start: number, end: number): void {
  if (!ctx.reads || ctx.readCall === undefined || end < start) {
    return
  }
  const prior = ctx.reads.get(rel)
  const ranges = prior && prior.sha256 === sha ? [...prior.ranges] : []
  ranges.push({ start, end, call: ctx.readCall })
  ctx.reads.set(rel, { sha256: sha, ranges })
}

/** Номер вызова, если каждый номер от start до end уже был в ответе. Иначе null. */
function coveredCall(ranges: ReadMemo['ranges'], start: number, end: number): number | null {
  if (end < start) {
    return null
  }
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)
  let cursor = start
  let since = 0
  for (const range of sorted) {
    if (range.end < cursor) {
      continue
    }
    if (range.start > cursor) {
      return null
    }
    since = Math.max(since, range.call)
    cursor = range.end + 1
    if (cursor > end) {
      return since
    }
  }
  return cursor > end ? since : null
}

/**
 * Диапазон как раньше: offset_line с 1, max_lines не выше READ_LINES_MAX.
 * sha256 — от всего файла, не от куска.
 * unchanged — только если этот диапазон уже целиком ушёл в ответ read_file при том же хеше.
 */
async function readFileTool(ctx: ToolRunContext, raw: z.infer<typeof readArgs>, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) {
    throw new Error('tool_timeout')
  }
  if (raw.max_lines !== undefined && raw.max_lines > READ_LINES_MAX) {
    return fail('слишком много строк')
  }
  const found = await resolveToolPath(ctx.sandbox, raw.path, 'file')
  if (!found.ok) {
    return fail(found.reason)
  }
  const read = await readSandboxedFile(ctx.sandbox, raw.path, ctx.hooks, signal)
  if (!read.ok) {
    return fail(read.reason)
  }
  if (read.bytes.length > READ_FILE_MAX) {
    return fail('файл больше 256 КиБ')
  }
  if (isBinary(read.bytes)) {
    return JSON.stringify({ ok: true, binary: true })
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)
  const rows = text.length === 0 ? [] : text.split(/\n/u)
  if (text.endsWith('\n')) {
    rows.pop()
  }
  const sha = sha256Hex(read.bytes)
  const total = countLines(text)
  const start = raw.offset_line ?? 1
  const max = raw.max_lines ?? READ_LINES_MAX
  const end = Math.min(total, start + max - 1)
  const prior = ctx.reads?.get(found.rel)
  const shaHintOk = raw.if_sha256 === undefined || raw.if_sha256 === sha
  const since = shaHintOk && prior && prior.sha256 === sha ? coveredCall(prior.ranges, start, end) : null
  if (since !== null) {
    return JSON.stringify({
      ok: true,
      unchanged: true,
      path: found.rel,
      sha256: sha,
      lines: total,
      since_call: since,
    })
  }
  const offset = start - 1
  if (offset >= rows.length) {
    return JSON.stringify({ ok: true, path: found.rel, text: '', lines: 0, sha256: sha, total_lines: total })
  }
  const slice = rows.slice(offset, offset + max)
  const body = slice.join('\n')
  if (Buffer.byteLength(body) > READ_CALL_MAX) {
    return fail('за вызов больше 64 КиБ')
  }
  rememberSpan(ctx, found.rel, sha, start, start + slice.length - 1)
  return JSON.stringify({
    ok: true,
    path: found.rel,
    text: body,
    lines: slice.length,
    sha256: sha,
    total_lines: total,
  })
}

async function searchTool(ctx: ToolRunContext, query: string, rel: string, signal?: AbortSignal): Promise<string> {
  if (query.length < SEARCH_QUERY_MIN || query.length > SEARCH_QUERY_MAX) {
    return fail('длина запроса')
  }
  const root = await resolveToolPath(ctx.sandbox, rel, 'dir')
  if (!root.ok) {
    return fail(root.reason)
  }
  const matches: Array<{ path: string; line: number; text: string }> = []
  let files = 0
  let dirs = 0
  let bytes = 0
  const stack = [root.abs]
  const relOf = new Map<string, string>([[root.abs, root.rel]])
  while (stack.length > 0) {
    if (signal?.aborted) {
      throw new Error('tool_timeout')
    }
    const dirAbs = stack.pop()
    if (!dirAbs) {
      break
    }
    dirs += 1
    if (dirs > SEARCH_DIRS_MAX) {
      return fail('слишком много каталогов')
    }
    const opened = await opendir(dirAbs, dirOptions(signal))
    try {
      for await (const entry of opened) {
        if (signal?.aborted) {
          throw new Error('tool_timeout')
        }
        const abs = path.join(dirAbs, entry.name)
        const parentRel = relOf.get(dirAbs) ?? ''
        const childRel = parentRel.length === 0 ? entry.name : `${parentRel}/${entry.name}`
        let st: Awaited<ReturnType<typeof lstat>>
        try {
          st = await lstat(abs)
        } catch {
          continue
        }
        if (st.isSymbolicLink() || segmentDenied(entry.name) || pathDenied(childRel) || gitignoreDenies(ctx.sandbox.gitignore, childRel)) {
          continue
        }
        if (st.isDirectory()) {
          relOf.set(abs, childRel)
          stack.push(abs)
          continue
        }
        if (!st.isFile() || st.nlink > 1) {
          continue
        }
        files += 1
        if (files > SEARCH_FILES_MAX) {
          return fail('слишком много файлов')
        }
        bytes += Number(st.size)
        if (bytes > SEARCH_BYTES_MAX) {
          return fail('слишком большой обход')
        }
        const read = await readSandboxedFile(ctx.sandbox, childRel, ctx.hooks, signal)
        if (!read.ok || isBinary(read.bytes)) {
          continue
        }
        const text = new TextDecoder('utf-8', { fatal: false }).decode(read.bytes)
        const lines = text.split(/\n/u)
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index] ?? ''
          if (!line.includes(query)) {
            continue
          }
          if (matches.length >= SEARCH_MATCH_MAX) {
            return fail('слишком много совпадений')
          }
          matches.push({
            path: childRel,
            line: index + 1,
            text: line.length > SEARCH_LINE_MAX ? line.slice(0, SEARCH_LINE_MAX) : line,
          })
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        throw new Error('tool_timeout')
      }
      throw error
    } finally {
      await opened.close().catch(() => undefined)
    }
  }
  return JSON.stringify({ ok: true, matches })
}

export async function runTool(
  ctx: ToolRunContext,
  name: string,
  argsText: string,
  hooks?: SandboxHooks,
  signal?: AbortSignal,
): Promise<string> {
  void hooks
  if (signal?.aborted) {
    throw new Error('tool_timeout')
  }
  const body = await dispatchTool(ctx, name, argsText, signal)
  const code = body.includes('"ok":true') ? 'ok' : 'deny'
  logSafe(`tool: ${name} ${code} ${Buffer.byteLength(body)}`)
  return body
}

async function dispatchTool(ctx: ToolRunContext, name: string, argsText: string, signal?: AbortSignal): Promise<string> {
  if (!KNOWN.has(name)) {
    return fail('неизвестный инструмент')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(argsText) as unknown
  } catch {
    return fail('аргументы не json')
  }
  if (name === 'list_dir') {
    const args = listArgs.safeParse(parsed)
    return args.success ? listDir(ctx, args.data.path, signal) : fail('аргументы')
  }
  if (name === 'read_file') {
    const args = readArgs.safeParse(parsed)
    return args.success ? readFileTool(ctx, args.data, signal) : fail('аргументы')
  }
  if (name === 'list_symbols') {
    const args = symbolArgs.safeParse(parsed)
    if (!args.success) {
      return fail('аргументы')
    }
    return listSymbols({
      sandbox: ctx.sandbox,
      projectId: ctx.projectId,
      dataDir: ctx.dataDir,
      rel: args.data.path,
      hooks: ctx.hooks,
      signal,
    })
  }
  if (name === 'search') {
    const args = searchArgs.safeParse(parsed)
    return args.success ? searchTool(ctx, args.data.query, args.data.path ?? '', signal) : fail('аргументы')
  }
  if (ctx.level !== 'propose') {
    return fail('предложение выключено')
  }
  if (ctx.gitNotice) {
    return fail(ctx.gitNotice)
  }
  const args = proposeArgs.safeParse(parsed)
  if (!args.success) {
    return fail('аргументы')
  }
  const made = await createProposal({
    projectReal: ctx.projectReal,
    dataDir: ctx.dataDir,
    dataReal: ctx.dataReal,
    launcherCwd: ctx.launcherCwd,
    configReal: ctx.configReal,
    respectGitignore: ctx.respectGitignore,
    projectId: ctx.projectId,
    botId: ctx.botId,
    taskId: ctx.taskId,
    summary: args.data.summary,
    diff: args.data.diff,
    now: ctx.now,
    hooks: ctx.hooks,
    applyMode: ctx.applyMode,
    signal,
  })
  return made.ok ? JSON.stringify({ ok: true, id: made.id, mode: made.mode }) : fail(made.error)
}

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'Один уровень каталога проекта. Путь относительный, корень — пустая строка или точка.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Прочитать диапазон текстового файла. Повтор уже отданного диапазона при том же sha256 возвращает только хеш, без тела.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          offset_line: { type: 'integer' },
          max_lines: { type: 'integer' },
          if_sha256: { type: 'string' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_symbols',
      description: 'Карта символов файла или каталога: путь, sha256, число строк, имена. Тела файлов нет.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: 'Найти подстроку в текстовых файлах. Регулярные выражения не поддерживаются.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string' },
          path: { type: 'string' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_patch',
      description: 'Предложить unified diff. Файлы не меняются, пока владелец не нажмёт «Применить».',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          diff: { type: 'string' },
          summary: { type: 'string' },
        },
        required: ['diff', 'summary'],
      },
    },
  },
] as const

export function toolDefinitions(level: 'read' | 'propose', offerPropose: boolean): unknown[] {
  const names = new Set(['list_dir', 'read_file', 'search', 'list_symbols'])
  if (level === 'propose' && offerPropose) {
    names.add('propose_patch')
  }
  return TOOL_DEFINITIONS.filter((item) => names.has(item.function.name))
}
