/**
 * FILE: apps/server/src/tools/symbols.ts
 * НАЗНАЧЕНИЕ: карта символов файла или каталога без тела файлов.
 * ВХОД: относительный путь и песочница. Кэш — data_dir/index/<project_id>.json.
 * ВЫХОД: путь, sha256, число строк и список имён. Текста файла в ответе нет.
 * Разбор — свои регулярные правила, без tree-sitter и парсера TypeScript.
 * Чужое расширение остаётся в карте с пустым списком. Бинарник в каталоге пропускается.
 */

import { createHash } from 'node:crypto'
import { lstat, mkdir, opendir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { idSchema } from '@tinybots/schema'
import { readSandboxedFile, resolveToolPath, type SandboxContext, type SandboxHooks } from './sandbox.js'
import { gitignoreDenies } from './gitignore.js'
import { pathDenied, segmentDenied } from './names.js'
import { writeAtomic } from '../store/atomic.js'
import {
  BINARY_PROBE,
  LIST_DEPTH_MAX,
  READ_FILE_MAX,
  SYMBOL_BYTES_MAX,
  SYMBOL_FILES_MAX,
} from './limits.js'

export type SymbolKind = 'export' | 'class' | 'function' | 'type'

export type FileSymbol = {
  kind: SymbolKind
  name: string
  line: number
}

const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])
const NAME = /^[A-Za-z_$][\w$]*$/

const RULES: ReadonlyArray<{ kind: SymbolKind; re: RegExp }> = [
  { kind: 'function', re: /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'class', re: /^(?:export\s+(?:default\s+)?)?class\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'type', re: /^(?:export\s+)?(?:type|interface|enum)\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'export', re: /^export\s+(?:default\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/ },
]

const NAMED_EXPORT = /^export\s+(?:type\s+)?\{([^}]+)\}/

const symbolSchema = z.strictObject({
  kind: z.enum(['export', 'class', 'function', 'type']),
  name: z.string().min(1).max(80),
  line: z.number().int().positive(),
})

const indexFileSchema = z.strictObject({
  path: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  lines: z.number().int().nonnegative(),
  mtime_ms: z.number(),
  symbols: z.array(symbolSchema),
})

const indexSchema = z.strictObject({
  schema_version: z.literal(1),
  project_id: idSchema,
  files: z.array(indexFileSchema),
})

type IndexFile = z.infer<typeof indexFileSchema>
type IndexBody = z.infer<typeof indexSchema>

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** NUL в первых 8 КиБ или невалидный UTF-8. Байты дальше этой проверки в карту не кладём. */
export function looksBinary(bytes: Buffer): boolean {
  const probe = bytes.subarray(0, BINARY_PROBE)
  if (probe.includes(0)) {
    return true
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return false
  } catch {
    return true
  }
}

export function countLines(text: string): number {
  if (text.length === 0) {
    return 0
  }
  const lines = text.split(/\n/u)
  if (text.endsWith('\n')) {
    lines.pop()
  }
  return lines.length
}

function pushSymbol(out: FileSymbol[], kind: SymbolKind, name: string, line: number): void {
  if (!NAME.test(name) || name.length > 80) {
    return
  }
  if (out.some((item) => item.kind === kind && item.name === name && item.line === line)) {
    return
  }
  if (out.length >= 400) {
    return
  }
  out.push({ kind, name, line })
}

/**
 * Имена объявлений. Строка комментария и тело блока комментария не разбираются.
 * Совпадение внутри строки возможно: это карта, не компилятор, текста строки в ответе нет.
 */
export function parseSymbols(text: string): FileSymbol[] {
  const out: FileSymbol[] = []
  const lines = text.split(/\n/u)
  let block = false
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index] ?? ''
    if (block) {
      const end = line.indexOf('*/')
      if (end < 0) {
        continue
      }
      block = false
      line = line.slice(end + 2)
    }
    const open = line.indexOf('/*')
    if (open >= 0) {
      const close = line.indexOf('*/', open + 2)
      if (close < 0) {
        block = true
        line = line.slice(0, open)
      } else {
        line = `${line.slice(0, open)} ${line.slice(close + 2)}`
      }
    }
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('//') || trimmed.startsWith('*')) {
      continue
    }
    let matched = false
    for (const rule of RULES) {
      const found = rule.re.exec(trimmed)
      if (found?.[1]) {
        pushSymbol(out, rule.kind, found[1], index + 1)
        matched = true
        break
      }
    }
    if (matched) {
      continue
    }
    const named = NAMED_EXPORT.exec(trimmed)
    if (!named?.[1]) {
      continue
    }
    for (const part of named[1].split(',')) {
      const piece = part.trim()
      if (piece.length === 0) {
        continue
      }
      const alias = /^(?:type\s+)?[A-Za-z_$][\w$]*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(piece)
      const plain = alias?.[1] ?? piece.replace(/^type\s+/, '')
      pushSymbol(out, 'export', plain, index + 1)
    }
  }
  return out
}

function codeExt(rel: string): boolean {
  const base = rel.split('/').pop() ?? rel
  const dot = base.lastIndexOf('.')
  if (dot < 0) {
    return false
  }
  return CODE_EXT.has(base.slice(dot).toLowerCase())
}

function indexPath(dataDir: string, projectId: string): string | null {
  if (!idSchema.safeParse(projectId).success) {
    return null
  }
  return path.join(dataDir, 'index', `${projectId}.json`)
}

async function readIndex(dataDir: string, projectId: string): Promise<Map<string, IndexFile>> {
  const file = indexPath(dataDir, projectId)
  const map = new Map<string, IndexFile>()
  if (!file) {
    return map
  }
  try {
    const parsed = indexSchema.safeParse(JSON.parse(await readFile(file, 'utf8')) as unknown)
    if (!parsed.success || parsed.data.project_id !== projectId) {
      return map
    }
    for (const row of parsed.data.files) {
      map.set(row.path, row)
    }
  } catch {
    return map
  }
  return map
}

async function writeIndex(dataDir: string, projectId: string, files: Map<string, IndexFile>): Promise<void> {
  const file = indexPath(dataDir, projectId)
  if (!file) {
    return
  }
  const body: IndexBody = {
    schema_version: 1,
    project_id: projectId,
    files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
  }
  const parsed = indexSchema.safeParse(body)
  if (!parsed.success) {
    return
  }
  await mkdir(path.dirname(file), { recursive: true })
  await writeAtomic(file, `${JSON.stringify(parsed.data)}\n`)
}

type Listed = { rel: string; mtimeMs: number }

async function listFiles(
  sandbox: SandboxContext,
  rel: string,
  signal?: AbortSignal,
): Promise<{ ok: true; files: Listed[] } | { ok: false; error: string }> {
  const root = await resolveToolPath(sandbox, rel, 'dir')
  if (!root.ok) {
    return { ok: false, error: root.reason }
  }
  const files: Listed[] = []
  const stack = [root.abs]
  const relOf = new Map<string, string>([[root.abs, root.rel]])
  let depthGuard = 0
  while (stack.length > 0) {
    if (signal?.aborted) {
      throw new Error('tool_timeout')
    }
    const dirAbs = stack.pop()
    if (!dirAbs) {
      break
    }
    depthGuard += 1
    if (depthGuard > 100_000) {
      return { ok: false, error: 'слишком много каталогов' }
    }
    const opened = await opendir(dirAbs)
    try {
      for await (const entry of opened) {
        if (signal?.aborted) {
          throw new Error('tool_timeout')
        }
        const parentRel = relOf.get(dirAbs) ?? ''
        const childRel = parentRel.length === 0 ? entry.name : `${parentRel}/${entry.name}`
        if (childRel.split('/').length > LIST_DEPTH_MAX) {
          continue
        }
        const abs = path.join(dirAbs, entry.name)
        let st: Awaited<ReturnType<typeof lstat>>
        try {
          st = await lstat(abs)
        } catch {
          continue
        }
        if (st.isSymbolicLink() || segmentDenied(entry.name) || pathDenied(childRel) || gitignoreDenies(sandbox.gitignore, childRel)) {
          continue
        }
        if (st.isDirectory()) {
          const nested = await resolveToolPath(sandbox, childRel, 'dir')
          if (!nested.ok) {
            continue
          }
          relOf.set(nested.abs, nested.rel)
          stack.push(nested.abs)
          continue
        }
        if (!st.isFile() || st.nlink > 1) {
          continue
        }
        if (st.size > READ_FILE_MAX) {
          continue
        }
        files.push({ rel: childRel, mtimeMs: Math.round(st.mtimeMs) })
        if (files.length > SYMBOL_FILES_MAX) {
          return { ok: false, error: 'слишком много файлов' }
        }
      }
    } finally {
      await opened.close().catch(() => undefined)
    }
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel))
  return { ok: true, files }
}

type PublicFile = {
  path: string
  sha256: string
  lines: number
  symbols: FileSymbol[]
}

async function describe(
  sandbox: SandboxContext,
  rel: string,
  mtimeMs: number,
  cache: Map<string, IndexFile>,
  hooks?: SandboxHooks,
  signal?: AbortSignal,
): Promise<PublicFile | null> {
  const cached = cache.get(rel)
  if (cached && cached.mtime_ms === mtimeMs) {
    return { path: rel, sha256: cached.sha256, lines: cached.lines, symbols: cached.symbols }
  }
  const read = await readSandboxedFile(sandbox, rel, hooks, signal)
  if (!read.ok || read.bytes.length > READ_FILE_MAX || looksBinary(read.bytes)) {
    return null
  }
  const sha = sha256Hex(read.bytes)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)
  const lines = countLines(text)
  const symbols = cached && cached.sha256 === sha
    ? cached.symbols
    : (codeExt(rel) ? parseSymbols(text) : [])
  const row: IndexFile = { path: rel, sha256: sha, lines, mtime_ms: mtimeMs, symbols }
  cache.set(rel, row)
  return { path: rel, sha256: sha, lines, symbols }
}

export async function listSymbols(input: {
  sandbox: SandboxContext
  projectId: string
  dataDir: string
  rel: string
  hooks?: SandboxHooks
  signal?: AbortSignal
}): Promise<string> {
  const fail = (error: string): string => JSON.stringify({ ok: false, error })
  if (input.signal?.aborted) {
    throw new Error('tool_timeout')
  }
  const found = await resolveToolPath(input.sandbox, input.rel, 'file')
  if (!found.ok) {
    return fail(found.reason)
  }
  let st: Awaited<ReturnType<typeof lstat>>
  try {
    st = await lstat(found.abs)
  } catch {
    return fail('путь')
  }
  if (st.isSymbolicLink()) {
    return fail('ссылка')
  }
  const cache = await readIndex(input.dataDir, input.projectId)
  if (st.isDirectory()) {
    const listed = await listFiles(input.sandbox, found.rel, input.signal)
    if (!listed.ok) {
      return fail(listed.error)
    }
    const files: PublicFile[] = []
    for (const row of listed.files) {
      const described = await describe(input.sandbox, row.rel, row.mtimeMs, cache, input.hooks, input.signal)
      if (described) {
        files.push(described)
      }
    }
    await writeIndex(input.dataDir, input.projectId, cache).catch(() => undefined)
    const body = JSON.stringify({ ok: true, path: found.rel, files })
    if (Buffer.byteLength(body) > SYMBOL_BYTES_MAX) {
      return fail('карта больше лимита')
    }
    return body
  }
  if (!st.isFile() || st.nlink > 1) {
    return fail('не файл')
  }
  if (st.size > READ_FILE_MAX) {
    return fail('файл больше 256 КиБ')
  }
  const described = await describe(input.sandbox, found.rel, Math.round(st.mtimeMs), cache, input.hooks, input.signal)
  if (!described) {
    return fail('бинарный файл')
  }
  await writeIndex(input.dataDir, input.projectId, cache).catch(() => undefined)
  const body = JSON.stringify({ ok: true, ...described })
  if (Buffer.byteLength(body) > SYMBOL_BYTES_MAX) {
    return fail('карта больше лимита')
  }
  return body
}
