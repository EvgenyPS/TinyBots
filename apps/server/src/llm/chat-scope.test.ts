/**
 * FILE: apps/server/src/llm/chat-scope.test.ts
 * НАЗНАЧЕНИЕ: история хода режется по боту, проекту и чату.
 * ВХОД: два проекта и два чата, старый общий файл chats/<bot>.json.
 * ВЫХОД: чужая переписка не входит в запрос. Ход по задаче получает только бриф.
 * Старый файл не читается и не удаляется.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { stringify } from 'yaml'
import { afterEach, expect, test } from 'vitest'
import { repoRoot } from '../root.js'
import { deliverBrief, deliverChat } from './turn.js'
import { writeChat } from './store.js'

const KEY = 'demo-deepseek-key'
const dirs: string[] = []

afterEach(() => {
  delete process.env.DEEPSEEK_API_KEY
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function world(): { dir: string; configPath: string } {
  mkdirSync(path.join(repoRoot(), 'data'), { recursive: true })
  const dir = mkdtempSync(path.join(repoRoot(), 'data', 'vitest-scope-'))
  dirs.push(dir)
  mkdirSync(path.join(dir, 'tasks'), { recursive: true })
  mkdirSync(path.join(dir, 'folder'), { recursive: true })
  const chat = (id: string) => ({
    id,
    title: id,
    lead: 'nora',
    members: ['nora'],
    rules: { do: 'код', dont: 'чужое' },
    context: [],
    economy: { wake: 'mentioned_only', reply_limit: 'short' },
  })
  const project = (id: string, chats: string[]) => ({
    id,
    title: id,
    lead: 'nora',
    owner: 'owner',
    merge_executor: 'bitk',
    source: { files: { path: 'folder' } },
    chats: chats.map(chat),
  })
  const config = {
    schema_version: 1,
    owner: { name: 'Ника', confirms_merge: true },
    data_dir: '.',
    delivery: 'clipboard',
    bots: [
      {
        id: 'nora',
        name: 'Нора',
        role: 'справка',
        instructions: 'Коротко.',
        provider: 'deepseek',
        model: 'deepseek-chat',
        base_url: 'http://127.0.0.1:9/v1',
        api_key_env: 'DEEPSEEK_API_KEY',
      },
      { id: 'bitk', name: 'Бит', role: 'код' },
    ],
    projects: [project('alpha', ['one', 'two']), project('beta', ['one'])],
    economy: {
      defaults: { wake: 'mentioned_only', reply_limit: 'short', max_wakes_per_task: 3 },
      stale_after_hours: 6,
    },
  }
  writeFileSync(path.join(dir, 'config.yaml'), stringify(config), 'utf8')
  writeFileSync(path.join(dir, 'tasks', 'task-a.yaml'), stringify({
    schema_version: 1,
    updated_at: '2026-11-19T09:15:00Z',
    id: 'task-a',
    project: 'alpha',
    chat: 'one',
    assignee: 'nora',
    goal: 'БРИФ-МАРКЕР',
    inputs: [{ kind: 'path', value: 'src/app.txt' }],
    output: 'записка',
    done_when: 'текст на месте',
    out_of_scope: 'чужие чаты',
    reply_limit: 'short',
    due: '2026-11-20',
    status: 'working',
  }), 'utf8')
  return {
    dir,
    configPath: path.relative(repoRoot(), path.join(dir, 'config.yaml')).split(path.sep).join('/'),
  }
}

function capture(): { fetchImpl: typeof fetch; body: () => string } {
  let seen = ''
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    seen = String(init?.body ?? '')
    return new Response(JSON.stringify({ choices: [{ message: { content: 'готово' } }] }), { status: 200 })
  }) as typeof fetch
  return { fetchImpl, body: () => seen }
}

test('реплика проекта A не входит в ход проекта B, старый файл остаётся', async () => {
  process.env.DEEPSEEK_API_KEY = KEY
  const made = world()
  const legacy = path.join(made.dir, 'chats', 'nora.json')
  mkdirSync(path.dirname(legacy), { recursive: true })
  const legacyBody = `${JSON.stringify({ text: 'СТАРЫЙ-ОБЩИЙ' })}\n`
  writeFileSync(legacy, legacyBody, 'utf8')
  const at = '2026-11-19T10:00:00.000Z'
  await writeChat(made.dir, { botId: 'nora', projectId: 'alpha', chatId: 'one' }, [
    { role: 'user', text: 'РЕПЛИКА-АЛЬФЫ', at },
  ], new Date(at))
  const seen = capture()
  const spoken = await deliverChat({
    root: repoRoot(),
    options: { configPath: made.configPath },
    botId: 'nora',
    text: 'ход беты',
    projectId: 'beta',
    chatId: 'one',
    deps: { env: process.env, lookup: async () => ['127.0.0.1'], fetchImpl: seen.fetchImpl },
  })
  expect(spoken.ok).toBe(true)
  expect(seen.body()).not.toContain('РЕПЛИКА-АЛЬФЫ')
  expect(seen.body()).not.toContain('СТАРЫЙ-ОБЩИЙ')
  expect(seen.body()).toContain('ход беты')
  expect(readFileSync(legacy, 'utf8')).toBe(legacyBody)
})

test('реплика чата 1 не входит в ход чата 2 того же проекта', async () => {
  process.env.DEEPSEEK_API_KEY = KEY
  const made = world()
  const at = '2026-11-19T10:00:00.000Z'
  await writeChat(made.dir, { botId: 'nora', projectId: 'alpha', chatId: 'one' }, [
    { role: 'assistant', text: 'РЕПЛИКА-ЧАТА-1', at },
  ], new Date(at))
  const seen = capture()
  const spoken = await deliverChat({
    root: repoRoot(),
    options: { configPath: made.configPath },
    botId: 'nora',
    text: 'ход второго чата',
    projectId: 'alpha',
    chatId: 'two',
    deps: { env: process.env, lookup: async () => ['127.0.0.1'], fetchImpl: seen.fetchImpl },
  })
  expect(spoken.ok).toBe(true)
  expect(seen.body()).not.toContain('РЕПЛИКА-ЧАТА-1')
  expect(seen.body()).toContain('ход второго чата')
  const first = readFileSync(path.join(made.dir, 'chats', 'nora', 'alpha', 'one.json'), 'utf8')
  expect(first).toContain('РЕПЛИКА-ЧАТА-1')
  expect(first).not.toContain('ход второго чата')
})

test('ход по задаче получает только бриф', async () => {
  process.env.DEEPSEEK_API_KEY = KEY
  const made = world()
  const at = '2026-11-19T10:00:00.000Z'
  await writeChat(made.dir, { botId: 'nora', projectId: 'alpha', chatId: 'one' }, [
    { role: 'user', text: 'ИСТОРИЯ-ЧАТА', at },
  ], new Date(at))
  let seenBody = ''
  const spoken = await deliverBrief({
    root: repoRoot(),
    options: { configPath: made.configPath },
    projectId: 'alpha',
    chatId: 'one',
    taskId: 'task-a',
    deps: {
      env: process.env,
      lookup: async () => ['127.0.0.1'],
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        seenBody = String(init?.body ?? '')
        return new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({
            schema_version: 1,
            updated_at: '2026-11-19T10:05:00.000Z',
            task_id: 'task-a',
            state: 'working',
            links: [],
            verified: 'да',
            not_done: '',
            question_to_owner: '',
          }) } }],
        }), { status: 200 })
      }) as typeof fetch,
    },
  })
  expect(spoken.ok).toBe(true)
  const parsed = JSON.parse(seenBody) as { messages: Array<{ role: string; content: string }> }
  expect(parsed.messages.map((item) => item.role)).toEqual(['system', 'user'])
  expect(seenBody).toContain('БРИФ-МАРКЕР')
  expect(seenBody).not.toContain('ИСТОРИЯ-ЧАТА')
  expect(seenBody).toContain('response_format')
})
