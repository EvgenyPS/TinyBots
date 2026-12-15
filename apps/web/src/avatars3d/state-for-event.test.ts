/**
 * FILE: apps/web/src/avatars3d/state-for-event.test.ts
 * НАЗНАЧЕНИЕ: таблица событий и тайминги позы.
 * ВХОД: чистые вызовы stateForEvent и visibleState.
 * ВЫХОД: ожидания. Сервер и WebGL здесь не нужны.
 */

import { describe, expect, test } from 'vitest'
import { faceForTools, stateForEvent, visibleState, BORED_AFTER_MS, DONE_HOLD_MS, type BotEvent } from './state-for-event'
import { AVATAR_3D_STATES, prefersStaticAvatar, svgStateFor, type Avatar3dState } from './states'

const TABLE: Array<[BotEvent, Avatar3dState | null]> = [
  [{ kind: 'await_token' }, 'think'],
  [{ kind: 'stream_text' }, 'type'],
  [{ kind: 'tool', name: 'read_file' }, 'read'],
  [{ kind: 'tool', name: 'list_symbols' }, 'read'],
  [{ kind: 'tool', name: 'search' }, 'seek'],
  [{ kind: 'tool', name: 'list_dir' }, 'seek'],
  [{ kind: 'tool', name: 'propose_patch' }, 'code'],
  [{ kind: 'tool', name: 'web_search' }, 'web'],
  [{ kind: 'tool', name: 'review' }, 'review'],
  [{ kind: 'tool', name: 'mcp' }, 'mcp'],
  [{ kind: 'tool', name: 'mcp_browser' }, 'mcp'],
  [{ kind: 'tool', name: 'mcp:files' }, 'mcp'],
  [{ kind: 'tool', name: 'http_request' }, null],
  [{ kind: 'tool', name: 'unknown_tool' }, null],
  [{ kind: 'await_confirm' }, 'wait'],
  [{ kind: 'error' }, 'error'],
  [{ kind: 'done' }, 'done'],
  [{ kind: 'quiet' }, 'bored'],
  [{ kind: 'check_failed' }, 'bug'],
  [{ kind: 'idle' }, 'idle'],
]

describe('stateForEvent', () => {
  test('в модуле ровно 28 состояний референса', () => {
    expect(AVATAR_3D_STATES).toHaveLength(28)
    expect(new Set(AVATAR_3D_STATES).size).toBe(28)
  })

  test.each(TABLE)('%j → %s', (event, face) => {
    expect(stateForEvent(event)).toBe(face)
  })

  test('позы без события остаются в списке и сами не выбираются', () => {
    const used = new Set(TABLE.map((row) => row[1]).filter((face): face is Avatar3dState => face !== null))
    const idle = ['blink', 'look', 'talk', 'joy', 'anger', 'sad', 'insight', 'dance', 'listen', 'draw', 'music', 'write', 'calc', 'video']
    for (const name of idle) {
      expect(AVATAR_3D_STATES).toContain(name)
      expect(used.has(name as Avatar3dState)).toBe(false)
    }
  })

  test('из списка инструментов берётся последняя известная поза', () => {
    expect(faceForTools(['http_request', 'read_file', 'search'])).toBe('seek')
    expect(faceForTools(['http_request'])).toBeNull()
  })
})

describe('visibleState', () => {
  const base = { confirm: false, checkFailed: false }

  test('done держится две секунды и возвращается в покой', () => {
    expect(visibleState({ ...base, event: { kind: 'done' }, eventAt: 0, now: 0 })).toBe('done')
    expect(visibleState({ ...base, event: { kind: 'done' }, eventAt: 0, now: DONE_HOLD_MS - 1 })).toBe('done')
    expect(visibleState({ ...base, event: { kind: 'done' }, eventAt: 0, now: DONE_HOLD_MS })).toBe('idle')
  })

  test('долгая тишина — bored, активный ход её не отдаёт', () => {
    expect(visibleState({ ...base, event: { kind: 'idle' }, eventAt: 0, now: BORED_AFTER_MS })).toBe('bored')
    expect(visibleState({ ...base, event: { kind: 'quiet' }, eventAt: 0, now: 0 })).toBe('bored')
    expect(visibleState({ ...base, event: { kind: 'await_token' }, eventAt: 0, now: BORED_AFTER_MS + 5 })).toBe('think')
  })

  test('ожидание подтверждения и упавшая проверка, когда ход свободен', () => {
    expect(visibleState({ event: { kind: 'idle' }, eventAt: 0, now: 10, confirm: true, checkFailed: false })).toBe('wait')
    expect(visibleState({ event: { kind: 'idle' }, eventAt: 0, now: 10, confirm: true, checkFailed: true })).toBe('bug')
    expect(visibleState({ event: { kind: 'done' }, eventAt: 0, now: DONE_HOLD_MS, confirm: true, checkFailed: false })).toBe('wait')
    expect(visibleState({ event: { kind: 'error' }, eventAt: 0, now: 10, confirm: true, checkFailed: true })).toBe('error')
  })
})

describe('svg fallback', () => {
  test('сжатая карта позы на текущий SVG', () => {
    expect(svgStateFor('think')).toBe('thinking')
    expect(svgStateFor('type')).toBe('talking')
    expect(svgStateFor('talk')).toBe('talking')
    expect(svgStateFor('done')).toBe('happy')
    expect(svgStateFor('joy')).toBe('happy')
    expect(svgStateFor('error')).toBe('error')
    expect(svgStateFor('bored')).toBe('sleep')
    expect(svgStateFor('read')).toBe('idle')
    expect(svgStateFor('code')).toBe('idle')
    expect(svgStateFor('web')).toBe('idle')
    expect(svgStateFor('mcp')).toBe('idle')
  })

  test('reduced-motion и нет WebGL оставляют SVG', () => {
    expect(prefersStaticAvatar({ reducedMotion: true, webgl: true })).toBe(true)
    expect(prefersStaticAvatar({ reducedMotion: false, webgl: false })).toBe(true)
    expect(prefersStaticAvatar({ reducedMotion: false, webgl: true })).toBe(false)
  })
})
