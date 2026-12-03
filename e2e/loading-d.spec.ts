/**
 * FILE: e2e/loading-d.spec.ts
 * НАЗНАЧЕНИЕ: видимые режимы интро D без окна Tauri.
 * Страница — public/loading.html из сборки.
 * location.replace у окна не подменяется, поэтому уход ловим по переходу на /index.html,
 * а режим — сообщением из страницы, пока она ещё жива.
 */

import { expect, test, type Page } from '@playwright/test'
import { boot, origin } from './harness'

type Mark = { fly: string; mode: string; start: number; flyAt: number }

async function openLoading(page: Page, port: number) {
  await page.goto(`${origin(port)}/loading.html`)
  await page.waitForFunction(() => document.documentElement.dataset.js === '1')
}

async function seekIntro(page: Page) {
  await page.evaluate(() => {
    for (const an of document.getAnimations()) {
      const name = 'animationName' in an ? String(an.animationName) : ''
      if (name.startsWith('tb-intro')) an.currentTime = 5000
    }
  })
}

async function watchLeave(page: Page) {
  const mark: Mark = { fly: '', mode: '', start: 0, flyAt: 0 }
  await page.exposeFunction('tbMark', (phase: string, fly: string, mode: string) => {
    if (phase === 'start' && !mark.start) mark.start = Date.now()
    if (phase === 'fly' && !mark.flyAt) {
      mark.fly = fly
      mark.mode = mode
      mark.flyAt = Date.now()
    }
  })
  return mark
}

async function ready(page: Page, mode: string, click: boolean, dest: 'rail' | 'wizard' = 'rail') {
  const nav = page.waitForURL(dest === 'wizard' ? '**/setup.html' : '**/index.html', { waitUntil: 'commit' })
  await page.evaluate(({ next, onClick, where }) => {
    const root = document.documentElement
    const obs = new MutationObserver(() => {
      const fly = root.dataset.fly || ''
      if (!fly) return
      const bridge = window as unknown as { tbMark?: (phase: string, fly: string, mode: string) => void }
      if (bridge.tbMark) bridge.tbMark('fly', fly, root.dataset.flyMode || '')
      if (onClick && fly === 'on' && root.dataset.flyMode === 'full' && !root.dataset.clickAt) {
        root.dataset.clickAt = '1'
        root.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      }
    })
    obs.observe(root, { attributes: true, attributeFilter: ['data-fly', 'data-fly-mode'] })
    const bridge = window as unknown as { tbMark?: (phase: string, fly: string, mode: string) => void }
    if (bridge.tbMark) bridge.tbMark('start', '', '')
    root.dataset.dest = where
    root.dataset.handoff = next
    root.dataset.state = 'ready'
  }, { next: mode, onClick: click, where: dest })
  await nav
  return Date.now()
}

test('short уходит не позже 300 мс, full около секунды и не позже 1100', async ({ page }) => {
  const server = await boot('demo/sets/primary/config.yaml')
  try {
    const mark = await watchLeave(page)
    await openLoading(page, server.port)
    // Без промотки: ready в середине интро, short всё равно уходит не позже 300 мс.
    const shortEnd = await ready(page, 'short', false)
    const shortMs = shortEnd - mark.start
    expect(mark.mode).toBe('short')
    expect(shortMs).toBeLessThanOrEqual(300)
    expect(shortMs).toBeGreaterThan(120)

    await openLoading(page, server.port)
    await seekIntro(page)
    mark.start = 0
    mark.flyAt = 0
    const fullEnd = await ready(page, 'full', false)
    const fullMs = fullEnd - mark.start
    expect(mark.mode).toBe('full')
    expect(mark.fly).toBe('on')
    expect(fullMs).toBeGreaterThanOrEqual(900)
    expect(fullMs).toBeLessThanOrEqual(1100)
  } finally {
    await server.stop()
  }
})

test('клик во время full уводит не позже 200 мс', async ({ page }) => {
  const server = await boot('demo/sets/primary/config.yaml')
  try {
    const mark = await watchLeave(page)
    await openLoading(page, server.port)
    await seekIntro(page)
    const end = await ready(page, 'full', true)
    expect(mark.fly).toBe('on')
    expect(mark.flyAt).toBeGreaterThan(0)
    const ms = end - mark.flyAt
    expect(ms).toBeLessThanOrEqual(200)
    expect(ms).toBeGreaterThan(30)
  } finally {
    await server.stop()
  }
})

test('клик до ready при handoff full даёт short', async ({ page }) => {
  const server = await boot('demo/sets/primary/config.yaml')
  try {
    const mark = await watchLeave(page)
    await openLoading(page, server.port)
    await page.evaluate(() => {
      document.documentElement.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    await seekIntro(page)
    const end = await ready(page, 'full', false)
    const ms = end - mark.start
    expect(mark.mode).toBe('short')
    expect(ms).toBeLessThanOrEqual(300)
  } finally {
    await server.stop()
  }
})

test('ready на 2 с не начинает перелёт раньше 5 с', async ({ page }) => {
  const server = await boot('demo/sets/primary/config.yaml')
  try {
    await openLoading(page, server.port)
    await page.waitForTimeout(2000)
    await page.evaluate(() => {
      document.documentElement.dataset.handoff = 'full'
      document.documentElement.dataset.dest = 'rail'
      document.documentElement.dataset.state = 'ready'
    })
    await page.waitForTimeout(2000)
    const early = await page.evaluate(() => document.documentElement.dataset.fly ?? '')
    expect(early).toBe('')
    await page.waitForTimeout(1600)
    const later = await page.evaluate(() => document.documentElement.dataset.fly ?? '')
    expect(later).toBe('on')
  } finally {
    await server.stop()
  }
})

test('dest wizard садится в знак 28 px и открывает setup.html один раз', async ({ page }) => {
  const server = await boot('demo/sets/primary/config.yaml')
  try {
    await openLoading(page, server.port)
    await seekIntro(page)
    const size = await page.evaluate(() => {
      const root = document.documentElement
      root.dataset.dest = 'wizard'
      return getComputedStyle(root).getPropertyValue('--logo-size').trim()
    })
    expect(size).toBe('28px')
    const end = await ready(page, 'short', false, 'wizard')
    expect(page.url()).toContain('setup.html')
    expect(page.url()).not.toContain('index.html')
    await expect(page.getByTestId('setup-wizard')).toBeVisible()
    await expect(page.getByTestId('brand-mark')).toBeVisible()
    const box = await page.getByTestId('brand-mark').boundingBox()
    expect(box?.width).toBeGreaterThan(26)
    expect(box?.width).toBeLessThan(30)
    expect(box?.x).toBeGreaterThan(24)
    expect(box?.x).toBeLessThan(32)
    expect(end).toBeGreaterThan(0)
  } finally {
    await server.stop()
  }
})

test('reduced-motion и fail уходят без перелёта', async ({ page }) => {
  const server = await boot('demo/sets/primary/config.yaml')
  try {
    const mark = await watchLeave(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openLoading(page, server.port)
    const reducedEnd = await ready(page, 'full', false)
    const reducedMs = reducedEnd - mark.start
    expect(mark.fly).toBe('rm')
    expect(mark.mode).toBe('')
    expect(reducedMs).toBeLessThan(800)

    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openLoading(page, server.port)
    await page.evaluate(() => {
      document.documentElement.dataset.state = 'fail'
    })
    await page.waitForTimeout(220)
    const state = await page.evaluate(() => ({
      fly: document.documentElement.dataset.fly ?? '',
      opacity: getComputedStyle(document.querySelector('.dd-page') as Element).opacity,
      path: location.pathname,
    }))
    expect(state.fly).toBe('')
    expect(Number(state.opacity)).toBeLessThan(1)
    expect(state.path).toContain('loading.html')
  } finally {
    await server.stop()
  }
})
