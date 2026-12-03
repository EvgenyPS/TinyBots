/**
 * FILE: apps/server/src/tools/tokens.test.ts
 * НАЗНАЧЕНИЕ: 0.3.6. Диапазон, sha256, «файл не изменился», карта символов.
 * ВХОД: временная папка. Секрет собирается в рантайме, в репозиторий целиком не пишется.
 * ВЫХОД: отказ вне корня и по denylist. Тела закрытых файлов в ответе нет.
 */

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { runTool, type ToolRunContext } from './call.js'
import { runToolLoop } from './loop.js'
import { maskToolText } from './mask.js'
import { READ_LINES_MAX } from './limits.js'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const NOW = new Date('2026-12-02T12:00:00.000Z')

async function world(): Promise<{ root: string; ctx: ToolRunContext }> {
  const made = await mkdtemp(path.join(tmpdir(), 'tinybots-tok-'))
  dirs.push(made)
  const root = await realpath(made)
  const data = path.join(root, 'data-box')
  await mkdir(data, { recursive: true })
  const dataReal = await realpath(data)
  await writeFile(path.join(dataReal, 'secret-data.txt'), 'DATA-CANARY')
  const ctx: ToolRunContext = {
    sandbox: {
      rootReal: root,
      dataReal,
      launcherConfigReal: null,
      respectGitignore: true,
      gitignore: [],
      platform: 'linux',
    },
    level: 'read',
    projectId: 'demo-keys',
    botId: 'nora',
    dataDir: dataReal,
    dataReal,
    launcherCwd: root,
    configReal: null,
    respectGitignore: true,
    projectReal: root,
    now: NOW,
  }
  return { root, ctx }
}

function json(raw: string): Record<string, unknown> {
  return JSON.parse(raw) as Record<string, unknown>
}

test('диапазон, sha256 и отказ сверх лимита строк', async () => {
  const { root, ctx } = await world()
  const body = 'one\ntwo\nthree\n'
  await writeFile(path.join(root, 'note.txt'), body)
  const sha = createHash('sha256').update(body).digest('hex')
  const read = json(await runTool(ctx, 'read_file', JSON.stringify({ path: 'note.txt', offset_line: 2, max_lines: 1 })))
  expect(read).toMatchObject({ ok: true, path: 'note.txt', text: 'two', lines: 1, sha256: sha, total_lines: 3 })
  expect(read.text).not.toContain('one')
  const over = json(await runTool(ctx, 'read_file', JSON.stringify({ path: 'note.txt', max_lines: READ_LINES_MAX + 1 })))
  expect(over).toMatchObject({ ok: false, error: 'слишком много строк' })
})

test('повтор в ходе и if_sha256 не отдают тело, смена файла отдаёт заново', async () => {
  const { root, ctx } = await world()
  const reads = new Map<string, { sha256: string; ranges: Array<{ start: number; end: number; call: number }> }>()
  const firstBody = 'alpha\n'
  await writeFile(path.join(root, 'note.txt'), firstBody)
  const sha = createHash('sha256').update(firstBody).digest('hex')
  const first = json(await runTool({ ...ctx, reads, readCall: 1 }, 'read_file', JSON.stringify({ path: 'note.txt' })))
  expect(first).toMatchObject({ ok: true, text: 'alpha', sha256: sha, total_lines: 1 })
  const again = json(await runTool({ ...ctx, reads, readCall: 2 }, 'read_file', JSON.stringify({ path: 'note.txt' })))
  expect(again).toEqual({ ok: true, unchanged: true, path: 'note.txt', sha256: sha, lines: 1, since_call: 1 })
  expect(again).not.toHaveProperty('text')
  const hinted = json(await runTool({ ...ctx, reads, readCall: 4 }, 'read_file', JSON.stringify({ path: 'note.txt', if_sha256: sha })))
  expect(hinted).toMatchObject({ ok: true, unchanged: true, sha256: sha })
  expect(hinted).not.toHaveProperty('text')
  const bare = json(await runTool(ctx, 'read_file', JSON.stringify({ path: 'note.txt', if_sha256: sha })))
  expect(bare).toMatchObject({ ok: true, text: 'alpha', sha256: sha })
  expect(bare).not.toHaveProperty('unchanged')
  const nextBody = 'beta\n'
  await writeFile(path.join(root, 'note.txt'), nextBody)
  const nextSha = createHash('sha256').update(nextBody).digest('hex')
  const changed = json(await runTool({ ...ctx, reads, readCall: 3 }, 'read_file', JSON.stringify({ path: 'note.txt' })))
  expect(changed).toMatchObject({ ok: true, text: 'beta', sha256: nextSha, total_lines: 1 })
  const missed = json(await runTool(ctx, 'read_file', JSON.stringify({ path: 'note.txt', if_sha256: sha })))
  expect(missed).toMatchObject({ ok: true, text: 'beta', sha256: nextSha })
})

test('два разных диапазона подряд, повтор того же диапазона — unchanged', async () => {
  const { root, ctx } = await world()
  await writeFile(path.join(root, 'note.txt'), '1\n2\n3\n4\n5\n6\n')
  const reads = new Map<string, { sha256: string; ranges: Array<{ start: number; end: number; call: number }> }>()
  const head = json(await runTool({ ...ctx, reads, readCall: 1 }, 'read_file', JSON.stringify({ path: 'note.txt', offset_line: 1, max_lines: 3 })))
  expect(head).toMatchObject({ ok: true, text: '1\n2\n3', lines: 3, total_lines: 6 })
  const overlap = json(await runTool({ ...ctx, reads, readCall: 2 }, 'read_file', JSON.stringify({ path: 'note.txt', offset_line: 2, max_lines: 4 })))
  expect(overlap).toMatchObject({ ok: true, text: '2\n3\n4\n5', lines: 4 })
  expect(overlap).not.toHaveProperty('unchanged')
  const tail = json(await runTool({ ...ctx, reads, readCall: 3 }, 'read_file', JSON.stringify({ path: 'note.txt', offset_line: 4, max_lines: 3 })))
  expect(tail).toMatchObject({ ok: true, text: '4\n5\n6', lines: 3 })
  expect(tail).not.toHaveProperty('unchanged')
  const again = json(await runTool({ ...ctx, reads, readCall: 4 }, 'read_file', JSON.stringify({ path: 'note.txt', offset_line: 1, max_lines: 3 })))
  expect(again).toMatchObject({ ok: true, unchanged: true, since_call: 1, lines: 6 })
  expect(again).not.toHaveProperty('text')
  const whole = json(await runTool({ ...ctx, reads, readCall: 5 }, 'read_file', JSON.stringify({ path: 'note.txt', offset_line: 1, max_lines: 6 })))
  expect(whole).toMatchObject({ ok: true, unchanged: true })
  expect(whole).not.toHaveProperty('text')
})

test('if_sha256 из list_symbols не прячет тело, пока read_file его не отдавал', async () => {
  const { root, ctx } = await world()
  await writeFile(path.join(root, 'src.ts'), 'export function alpha() {\n  return 1\n}\n')
  const map = json(await runTool(ctx, 'list_symbols', JSON.stringify({ path: 'src.ts' })))
  expect(map.ok).toBe(true)
  const sha = String(map.sha256)
  const reads = new Map<string, { sha256: string; ranges: Array<{ start: number; end: number; call: number }> }>()
  const first = json(await runTool({ ...ctx, reads, readCall: 1 }, 'read_file', JSON.stringify({ path: 'src.ts', if_sha256: sha })))
  expect(first).toMatchObject({ ok: true, text: 'export function alpha() {\n  return 1\n}', sha256: sha })
  expect(first).not.toHaveProperty('unchanged')
  const second = json(await runTool({ ...ctx, reads, readCall: 2 }, 'read_file', JSON.stringify({ path: 'src.ts', if_sha256: sha })))
  expect(second).toMatchObject({ ok: true, unchanged: true, sha256: sha, since_call: 1 })
  expect(second).not.toHaveProperty('text')
})

test('бинарник без байтов, секрет в выдаче маски маскируется', async () => {
  const { root, ctx } = await world()
  const marker = `sk-${'a'.repeat(20)}`
  await writeFile(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3, 4]))
  const binary = json(await runTool(ctx, 'read_file', JSON.stringify({ path: 'bin.dat' })))
  expect(binary).toEqual({ ok: true, binary: true })
  expect(JSON.stringify(binary)).not.toContain('\u0000')
  await writeFile(path.join(root, 'key.txt'), `token ${marker}\n`)
  const raw = await runTool(ctx, 'read_file', JSON.stringify({ path: 'key.txt' }))
  expect(raw.includes(marker)).toBe(true)
  const masked = maskToolText(raw)
  expect(masked.includes(marker)).toBe(false)
  expect(masked.includes('[secret]')).toBe(true)
  const logs: string[] = []
  const original = console.info
  console.info = (line: unknown) => {
    logs.push(String(line))
  }
  try {
    await runTool(ctx, 'read_file', JSON.stringify({ path: 'key.txt' }))
  } finally {
    console.info = original
  }
  expect(logs.join('\n').includes(marker)).toBe(false)
})

test('ход не кладёт тело повторного чтения в сообщение модели', async () => {
  const { root, ctx } = await world()
  const marker = 'BODY-REPEAT-CANARY'
  await writeFile(path.join(root, 'note.txt'), `${marker}\n`)
  let step = 0
  const bodies: string[] = []
  await runToolLoop({
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'demo',
    model: 'demo',
    system: 'sys',
    user: 'user',
    ctx,
    offerPropose: false,
    lookup: async () => ['127.0.0.1'],
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''))
      step += 1
      if (step === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [
                { id: 'a', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'note.txt' }) } },
                { id: 'b', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'note.txt' }) } },
              ],
            },
          }],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ок' } }] }), { status: 200 })
    }) as typeof fetch,
  })
  const second = bodies[1] ?? ''
  const markerAt = second.indexOf(marker)
  const unchangedAt = second.indexOf('unchanged')
  expect(markerAt).toBeGreaterThan(-1)
  expect(unchangedAt).toBeGreaterThan(markerAt)
  expect(second.slice(unchangedAt).includes(marker)).toBe(false)
})

const ATTACKS = [
  '../x',
  '\\\\srv\\share\\x',
  '//srv/share/x',
  '\\\\?\\C:\\x',
  '\\\\.\\COM1',
  'file.txt:stream',
  'NUL',
  'CON.txt',
  'COM\u00b9.txt',
  '.env',
  '.git/config',
  'keys/demo.pem',
  'id_demo.key',
]

test('list_symbols и read_file отвергают выход, UNC, устройства и denylist', async () => {
  const { root, ctx } = await world()
  ctx.sandbox.platform = 'win32'
  await writeFile(path.join(root, '.env'), 'ENV-CANARY')
  await mkdir(path.join(root, '.git'), { recursive: true })
  await writeFile(path.join(root, '.git', 'config'), 'GIT-CANARY')
  await mkdir(path.join(root, 'keys'), { recursive: true })
  await writeFile(path.join(root, 'keys', 'demo.pem'), 'PEM-CANARY')
  await writeFile(path.join(root, 'id_demo.key'), 'KEY-CANARY')
  for (const rel of ATTACKS) {
    for (const tool of ['read_file', 'list_symbols'] as const) {
      const answer = json(await runTool(ctx, tool, JSON.stringify({ path: rel })))
      expect(answer.ok, `${tool} ${rel}`).toBe(false)
      const packed = JSON.stringify(answer)
      expect(packed.includes('ENV-CANARY')).toBe(false)
      expect(packed.includes('GIT-CANARY')).toBe(false)
      expect(packed.includes('PEM-CANARY')).toBe(false)
      expect(packed.includes('KEY-CANARY')).toBe(false)
      expect(packed.includes('DATA-CANARY')).toBe(false)
    }
  }
  const dataRead = json(await runTool(ctx, 'read_file', JSON.stringify({ path: 'data-box/secret-data.txt' })))
  expect(dataRead.ok).toBe(false)
  expect(JSON.stringify(dataRead).includes('DATA-CANARY')).toBe(false)
})

test('карта символов без тела, кэш по sha256, чужое расширение пустое', async () => {
  const { root, ctx } = await world()
  const canary = 'SYMBOL-BODY-CANARY'
  await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'src', 'app.ts'), `export function alpha() {\n  return '${canary}'\n}\nexport class Box {}\nexport type Id = string\nexport const label = 1\n`)
  await writeFile(path.join(root, 'src', 'note.md'), `# ${canary}\n`)
  await writeFile(path.join(root, 'src', 'blob.bin'), Buffer.from([0, 1, 2]))
  const rootMap = json(await runTool(ctx, 'list_symbols', JSON.stringify({ path: '' })))
  expect(rootMap.ok).toBe(true)
  const map = json(await runTool(ctx, 'list_symbols', JSON.stringify({ path: 'src' })))
  expect(map.ok).toBe(true)
  const packed = JSON.stringify(map)
  expect(packed.includes(canary)).toBe(false)
  const files = map.files as Array<{ path: string; sha256: string; symbols: Array<{ kind: string; name: string; line: number }> }>
  const ts = files.find((item) => item.path === 'src/app.ts')
  const md = files.find((item) => item.path === 'src/note.md')
  expect(files.some((item) => item.path.endsWith('.bin'))).toBe(false)
  expect(ts?.symbols).toEqual([
    { kind: 'function', name: 'alpha', line: 1 },
    { kind: 'class', name: 'Box', line: 4 },
    { kind: 'type', name: 'Id', line: 5 },
    { kind: 'export', name: 'label', line: 6 },
  ])
  expect(md?.symbols).toEqual([])
  expect(typeof ts?.sha256).toBe('string')
  const cachePath = path.join(ctx.dataDir, 'index', 'demo-keys.json')
  const cache = await readFile(cachePath, 'utf8')
  expect(cache.includes(canary)).toBe(false)
  expect(cache.includes(ts?.sha256 ?? 'missing')).toBe(true)
  const indexRead = json(await runTool(ctx, 'read_file', JSON.stringify({ path: 'data-box/index/demo-keys.json' })))
  expect(indexRead.ok).toBe(false)
  await writeFile(path.join(root, 'src', 'app.ts'), 'export function beta() {\n  return 1\n}\n')
  const next = json(await runTool(ctx, 'list_symbols', JSON.stringify({ path: 'src/app.ts' })))
  expect(next.ok).toBe(true)
  expect((next.symbols as Array<{ name: string }>).map((item) => item.name)).toEqual(['beta'])
  expect(next.sha256).not.toBe(ts?.sha256)
  const cacheAfter = await readFile(cachePath, 'utf8')
  expect(cacheAfter.includes(String(next.sha256))).toBe(true)
  expect(cacheAfter.includes(canary)).toBe(false)
})
