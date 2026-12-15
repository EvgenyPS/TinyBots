/**
 * FILE: e2e/avatars-3d.spec.ts
 * НАЗНАЧЕНИЕ: поза аватара в чате и подсветка реплики бота.
 * ВХОД: локальный мок модели, бот grape с цветом violet.
 * ВЫХОД: при ответе data-state type, затем done и idle. У пользователя подсветки нет.
 * Reduced-motion оставляет SVG. Ключ вымышленный и в журнал не пишется.
 */

import http from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { stringify } from 'yaml'
import { boot, origin, type Running } from './harness'

const KEY = 'demo-avatar-key'
const REPLY = 'ОТВЕТ-АВАТАР'

async function startChat(): Promise<{ server: Running; base: string; dir: string; close: () => Promise<void> }> {
  const mock = http.createServer((_req, res) => {
    res.end(JSON.stringify({
      choices: [{ message: { content: REPLY } }],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    }))
  })
  await new Promise<void>((resolve) => {
    mock.listen(0, '127.0.0.1', () => resolve())
  })
  const address = mock.address()
  const mockPort = address && typeof address === 'object' ? address.port : 0
  mkdirSync(path.join(process.cwd(), 'data'), { recursive: true })
  const dir = mkdtempSync(path.join(process.cwd(), 'data', 'e2e-av3d-'))
  mkdirSync(path.join(dir, 'demo-project'), { recursive: true })
  const config = {
    schema_version: 1,
    owner: { name: 'Ника', confirms_merge: true },
    data_dir: '.',
    delivery: 'clipboard',
    timezone: 'Europe/Moscow',
    bots: [
      {
        id: 'nora',
        name: 'Нора',
        role: 'справка',
        instructions: 'Отвечай коротко.',
        provider: 'deepseek',
        model: 'deepseek-chat',
        base_url: `http://127.0.0.1:${mockPort}/v1`,
        api_key_env: 'DEEPSEEK_API_KEY',
        avatarId: 'grape',
        avatarColor: 'violet',
      },
    ],
    projects: [{
      id: 'demo-keys',
      title: 'Demo Keys',
      lead: 'nora',
      owner: 'owner',
      merge_executor: 'nora',
      source: { files: { path: 'demo-project' } },
      chats: [{
        id: 'build',
        title: 'Сборка',
        lead: 'nora',
        members: ['nora'],
        rules: { do: 'код', dont: 'чужие чаты' },
        context: [],
        economy: { wake: 'mentioned_only', reply_limit: 'short' },
      }],
    }],
    economy: {
      defaults: { wake: 'mentioned_only', reply_limit: 'short', max_wakes_per_task: 3 },
      stale_after_hours: 6,
    },
  }
  writeFileSync(path.join(dir, 'config.yaml'), stringify(config))
  const configPath = path.relative(process.cwd(), path.join(dir, 'config.yaml')).split(path.sep).join('/')
  const server = await boot(configPath, undefined, { DEEPSEEK_API_KEY: KEY })
  return {
    server,
    base: origin(server.port),
    dir,
    close: async () => {
      await server.stop()
      await new Promise<void>((resolve) => {
        mock.close(() => resolve())
      })
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function sendAndWatch(page: Page): Promise<void> {
  const avatar = page.getByTestId('chat-avatar')
  const typed = page.waitForFunction(() => {
    return document.querySelector('[data-testid="chat-avatar"]')?.getAttribute('data-state') === 'type'
  })
  await page.getByTestId('api-chat-input').fill('привет')
  await page.getByTestId('api-chat-send').click()
  await typed
  await expect(avatar).toHaveAttribute('data-state', 'done', { timeout: 5_000 })
  await expect(avatar).toHaveAttribute('data-state', 'idle', { timeout: 8_000 })
  const botLine = page.locator('[data-testid="api-chat-log"] .api-line[data-role="assistant"]')
  const userLine = page.locator('[data-testid="api-chat-log"] .api-line[data-role="user"]')
  await expect(botLine).toHaveAttribute('data-highlight', '1')
  await expect(userLine).not.toHaveAttribute('data-highlight', '1')
  await expect(page.getByTestId('api-chat-log')).toContainText(REPLY)
}

test('чат: печать, готово, покой и подсветка только у бота', async ({ page }) => {
  const run = await startChat()
  try {
    await page.goto(run.base)
    await expect(page.getByTestId('chat-avatar')).toBeVisible()
    await expect(page.getByTestId('chat-avatar')).toHaveAttribute('data-avatar', 'grape')
    await sendAndWatch(page)
    if (existsSync('/opt/cursor/artifacts')) {
      await page.screenshot({ path: '/opt/cursor/artifacts/tinybots-chat-dark.png' })
      await page.getByTestId('theme-toggle').click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
      await page.screenshot({ path: '/opt/cursor/artifacts/tinybots-chat-light.png' })
    }
    expect(run.server.logs().includes(KEY)).toBe(false)
  } finally {
    await run.close()
  }
})

test('reduced-motion показывает SVG и те же позы', async ({ page }) => {
  const run = await startChat()
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(run.base)
    const avatar = page.getByTestId('chat-avatar')
    await expect(avatar).toHaveAttribute('data-renderer', 'svg')
    await expect(avatar.locator('svg')).toBeVisible()
    await sendAndWatch(page)
    await expect(avatar).toHaveAttribute('data-renderer', 'svg')
  } finally {
    await run.close()
  }
})
