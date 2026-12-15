/**
 * FILE: apps/web/src/avatars3d/contrast.ts
 * НАЗНАЧЕНИЕ: подсветка сообщения бота его цветом с контрастом WCAG AA.
 * ВХОД: имя цвета из палитры или null («свой»), тема пульта.
 * ВЫХОД: цвет полосы, фон пузыря и цвет текста. Текст ≥ 4.5:1, полоса ≥ 3:1 к фону.
 * Фон пузыря — карточка с лёгкой примесью цвета. Если примесь роняет контраст, остаётся карточка.
 */

import manifest from '../avatars/manifest.json'

export type ThemeName = 'dark' | 'light'

export type MessageChrome = {
  bar: string
  background: string
  ink: string
}

type Rgb = [number, number, number]

const INK: Record<ThemeName, string> = {
  dark: '#f4f1ff',
  light: '#1a1430',
}

const CARD: Record<ThemeName, string> = {
  dark: '#221c34',
  light: '#ffffff',
}

const ACCENT: Record<ThemeName, string> = {
  dark: '#8b74ff',
  light: '#6b4cff',
}

const PALETTE = manifest.palette as Record<string, { hi: string; mid: string; lo: string }>

function rgb(hex: string): Rgb {
  const raw = hex.replace('#', '')
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
  ]
}

function channel(value: number): number {
  const n = value / 255
  return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

export function contrastRatio(a: string, b: string): number {
  const left = luminance(a)
  const right = luminance(b)
  const hi = Math.max(left, right)
  const lo = Math.min(left, right)
  return (hi + 0.05) / (lo + 0.05)
}

function mix(base: string, tint: string, amount: number): string {
  const from = rgb(base)
  const to = rgb(tint)
  const parts = [0, 1, 2].map((index) => Math.round(from[index] * (1 - amount) + to[index] * amount))
  return `#${parts.map((part) => part.toString(16).padStart(2, '0')).join('')}`
}

export function messageChrome(color: string | null, theme: ThemeName): MessageChrome {
  const ink = INK[theme]
  const card = CARD[theme]
  const row = color ? PALETTE[color] : undefined
  const bars = row ? [row.mid, row.lo, row.hi] : [ACCENT[theme]]
  let chosen: { bar: string; background: string; score: number } | null = null
  for (const bar of bars) {
    for (let step = 0; step <= 16; step += 1) {
      const amount = (step / 16) * 0.22
      const background = amount === 0 ? card : mix(card, bar, amount)
      const inkRatio = contrastRatio(ink, background)
      const barRatio = contrastRatio(bar, background)
      if (inkRatio < 4.5 || barRatio < 3) {
        continue
      }
      const score = amount * 20 + inkRatio
      if (!chosen || score > chosen.score) {
        chosen = { bar, background, score }
      }
    }
  }
  if (chosen) {
    return { bar: chosen.bar, background: chosen.background, ink }
  }
  const fallback = bars.find((bar) => contrastRatio(bar, card) >= 3) ?? ink
  return { bar: fallback, background: card, ink }
}

export function paletteNames(): string[] {
  return Object.keys(PALETTE)
}
