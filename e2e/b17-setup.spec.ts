/**
 * FILE: e2e/b17-setup.spec.ts
 * НАЗНАЧЕНИЕ: B17. Нет config.yaml — открывается мастер.
 * После прохода на диске валидный файл, на экране пульт с новыми именами.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { boot, origin } from './harness'
import { passWizard, sample } from './wizard-flow'

const dir = path.join(process.cwd(), 'data', 'e2e-b17')

test('шаг знакомства совпадает с макетом и без кнопки демо', async ({ page }) => {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(path.join(dir, 'app'), { recursive: true })
  const server = await boot('data/e2e-b17/config.yaml')
  try {
    await page.route('**/api/setup', async (route) => {
      const response = await route.fetch()
      const body = await response.json() as { demo?: boolean; target?: string; required?: boolean; exists?: boolean }
      body.demo = true
      body.target = 'config.yaml'
      body.required = true
      body.exists = false
      await route.fulfill({ response, json: body })
    })
    await page.goto(origin(server.port))
    await expect(page.getByRole('heading', { name: 'Привет! Соберём команду' })).toBeVisible()
    await expect(page.getByText('Пара вопросов — и боты готовы к работе.')).toBeVisible()
    await expect(page.getByTestId('open-demo')).toHaveCount(0)
    await expect(page.getByTestId('setup-minutes')).toContainText('3 мин')
    await expect(page.getByText('Как к вам обращаться').first()).toBeVisible()
    await expect(page.getByText('после выбора выше').first()).toBeVisible()
    await expect(page.locator('.wz-steps')).toHaveCSS('list-style-type', 'none')
    await expect(page.locator('.wz-steps-in')).toHaveCSS('list-style-type', 'none')
    const group = page.locator('.wz-rail-group')
    await expect(group.getByText('Первый проект')).toBeVisible()
    await expect(group.getByText('Название и папка')).toBeVisible()
    await expect(page.locator('.wz-step-on .wz-dot')).toContainText('1')
    await expect(page.getByText('Провайдеры моделей')).toBeVisible()
    await expect(page.getByText('Проверить и собрать')).toBeVisible()
  } finally {
    await server.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('кнопка «Открыть демо» остаётся, если цель — набор demo/', async ({ page }) => {
  rmSync(dir, { recursive: true, force: true })
  const server = await boot('data/e2e-b17/config.yaml')
  try {
    await page.route('**/api/setup', async (route) => {
      const response = await route.fetch()
      const body = await response.json() as { target?: string; required?: boolean }
      body.target = 'demo/sets/primary/config.yaml'
      body.required = true
      await route.fulfill({ response, json: body })
    })
    await page.goto(`${origin(server.port)}/setup`)
    await expect(page.getByTestId('open-demo')).toBeVisible()
  } finally {
    await server.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('полный проход пишет конфиг и открывает пульт', async ({ page }) => {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(path.join(dir, 'app'), { recursive: true })
  writeFileSync(path.join(dir, 'app', 'note.txt'), 'demo\n')
  const server = await boot('data/e2e-b17/config.yaml')
  try {
    await page.goto(origin(server.port))
    await passWizard(page, sample)
    const text = readFileSync(path.join(dir, 'config.yaml'), 'utf8')
    expect(text).toContain('schema_version: 1')
    expect(text).toContain('Demo Kit')
    expect(text).toContain('Nika')
    expect(text).toContain('Кедр')
  } finally {
    await server.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
