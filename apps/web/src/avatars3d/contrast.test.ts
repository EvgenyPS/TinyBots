/**
 * FILE: apps/web/src/avatars3d/contrast.test.ts
 * НАЗНАЧЕНИЕ: цвет подсветки и контраст WCAG AA в обеих темах.
 * ВХОД: палитра и пустой цвет.
 * ВЫХОД: полоса ≥ 3:1, текст ≥ 4.5:1 к фону пузыря.
 */

import { describe, expect, test } from 'vitest'
import { contrastRatio, messageChrome, paletteNames, type ThemeName } from './contrast'

describe('messageChrome', () => {
  test('белый на чёрном далеко от единицы, одинаковые цвета — единица', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeGreaterThan(20)
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5)
  })

  test.each(['dark', 'light'] as ThemeName[])('тема %s: вся палитра и свой цвет', (theme) => {
    const colors: Array<string | null> = [...paletteNames(), null]
    expect(colors.length).toBe(11)
    for (const color of colors) {
      const chrome = messageChrome(color, theme)
      expect(contrastRatio(chrome.ink, chrome.background)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(chrome.bar, chrome.background)).toBeGreaterThanOrEqual(3)
      expect(chrome.ink).toBe(theme === 'dark' ? '#f4f1ff' : '#1a1430')
    }
  })

  test('у разных цветов полоса не обязана совпадать', () => {
    const violet = messageChrome('violet', 'dark')
    const yellow = messageChrome('yellow', 'dark')
    expect(violet.bar).not.toBe(yellow.bar)
  })
})
