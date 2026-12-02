/**
 * FILE: e2e/models-035.spec.ts
 * НАЗНАЧЕНИЕ: мастер 0.3.5. Живой список мокается в браузере, в сеть провайдера не ходим.
 * Фолбэк, лимит контекста и переключатели возможностей.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { boot, origin } from './harness'

const dir = path.join(process.cwd(), 'data', 'e2e-models-035')

async function openTeam(page: Page, port: number) {
  await page.goto(origin(port))
  await page.getByTestId('owner-name').fill('Ника')
  await page.getByTestId('setup-next').click()
}

test('живой список, лимит контекста и возможности', async ({ page }) => {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(path.join(dir, 'app'), { recursive: true })
  writeFileSync(path.join(dir, 'app', 'note.txt'), 'demo\n')
  await page.route(/\/api\/secrets$/, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue()
      return
    }
    const raw = route.request().postData() ?? ''
    expect(raw.includes('sk-e2e-live')).toBe(true)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
  })
  await page.route(/\/api\/secrets\/check$/, async (route) => {
    const raw = route.request().postData() ?? ''
    expect(raw.includes('sk-e2e-live')).toBe(false)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, source: 'live', models: ['deepseek-flash', 'deepseek-v4-pro', 'live-only'] }),
    })
  })
  const server = await boot('data/e2e-models-035/config.yaml')
  try {
    await openTeam(page, server.port)
    await page.getByTestId('key-input-deepseek').fill('sk-e2e-live')
    await page.getByTestId('key-check-deepseek').click()
    await expect(page.getByTestId('key-status-deepseek')).toContainText('Ключ работает · доступно 3 моделей')
    await expect(page.getByTestId('model-chip-deepseek')).toHaveCount(3)
    await expect(page.getByTestId('models-stale-deepseek')).toHaveCount(0)
    await page.getByTestId('setup-next').click()
    await page.getByTestId('bot-edit-0').click()
    await page.getByTestId('bot-name-0').fill('Нора')
    await page.getByTestId('bot-role-0').fill('справка')
    await page.getByTestId('bot-api-0').check()
    const options = await page.getByTestId('bot-model-0').locator('option').allTextContents()
    expect(options).toEqual(['deepseek-flash', 'deepseek-v4-pro', 'live-only', 'своя'])
    await expect(page.getByTestId('bot-context-0')).toHaveValue('65536')
    await page.getByTestId('bot-context-0').selectOption('32768')
    await expect(page.getByTestId('bot-cap-image-0')).toBeChecked()
    await expect(page.getByTestId('bot-cap-video-0')).toHaveCount(0)
    await page.getByTestId('bot-cap-image-0').uncheck()
    await page.getByTestId('bot-model-0').selectOption('deepseek-v4-pro')
    await expect(page.getByTestId('bot-cap-image-0')).toHaveCount(0)
    await expect(page.getByTestId('bot-cap-video-0')).toHaveCount(0)
    await page.getByTestId('bot-model-0').selectOption('__custom__')
    await expect(page.getByTestId('bot-cap-image-0')).not.toBeChecked()
    await expect(page.getByTestId('bot-cap-video-0')).not.toBeChecked()
    await page.getByTestId('bot-cap-video-0').check()
    await expect(page.getByTestId('bot-context-0')).toHaveValue('32768')
  } finally {
    await server.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('фолбэк списка, если провайдер не ответил', async ({ page }) => {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(path.join(dir, 'app'), { recursive: true })
  writeFileSync(path.join(dir, 'app', 'note.txt'), 'demo\n')
  await page.route(/\/api\/secrets$/, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue()
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
  })
  await page.route(/\/api\/secrets\/check$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: false, code: 'network' }),
    })
  })
  const server = await boot('data/e2e-models-035/config.yaml')
  try {
    await openTeam(page, server.port)
    await page.getByTestId('key-input-deepseek').fill('sk-e2e-fallback')
    await page.getByTestId('key-check-deepseek').click()
    await expect(page.getByTestId('key-status-deepseek')).toContainText('Не удалось связаться с DeepSeek')
    await expect(page.getByTestId('models-stale-deepseek')).toContainText('список не обновлён')
    await expect(page.getByTestId('model-chip-deepseek').first()).toHaveText('deepseek-flash')
    await page.getByTestId('setup-next').click()
    await expect(page.getByTestId('setup-next')).toBeEnabled()
  } finally {
    await server.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
