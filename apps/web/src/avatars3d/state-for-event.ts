/**
 * FILE: apps/web/src/avatars3d/state-for-event.ts
 * НАЗНАЧЕНИЕ: чистое соответствие события бота и позы 3D-аватара.
 * ВХОД: событие хода и сколько миллисекунд оно уже висит.
 * ВЫХОД: состояние из списка референса либо null, если событие позу не задаёт.
 * Ход пульта — один JSON, не поток токенов. Пока запрос идёт, это await_token.
 * Текст ответа — stream_text. Имена инструментов приходят тем же ответом, если они были.
 */

import { type Avatar3dState, isAvatar3dState } from './states'

export const TYPE_HOLD_MS = 600
export const DONE_HOLD_MS = 2_000
export const BORED_AFTER_MS = 20_000
export const TOOL_HOLD_MS = 450

export type BotEvent =
  | { kind: 'await_token' }
  | { kind: 'stream_text' }
  | { kind: 'tool'; name: string }
  | { kind: 'await_confirm' }
  | { kind: 'error' }
  | { kind: 'done' }
  | { kind: 'quiet' }
  | { kind: 'check_failed' }
  | { kind: 'idle' }

const TOOL_FACE: Record<string, Avatar3dState> = {
  read_file: 'read',
  list_symbols: 'read',
  search: 'seek',
  list_dir: 'seek',
  propose_patch: 'code',
  web_search: 'web',
  review: 'review',
  mcp: 'mcp',
}

function faceOfTool(name: string): Avatar3dState | null {
  if (name.startsWith('mcp_') || name.startsWith('mcp:')) {
    return 'mcp'
  }
  const face = TOOL_FACE[name]
  return face ?? null
}

/** Событие → поза. null — событие есть, но лицо из-за него не меняем. */
export function stateForEvent(event: BotEvent): Avatar3dState | null {
  switch (event.kind) {
    case 'await_token':
      return 'think'
    case 'stream_text':
      return 'type'
    case 'tool':
      return faceOfTool(event.name)
    case 'await_confirm':
      return 'wait'
    case 'error':
      return 'error'
    case 'done':
      return 'done'
    case 'quiet':
      return 'bored'
    case 'check_failed':
      return 'bug'
    case 'idle':
      return 'idle'
    default:
      return null
  }
}

export type FaceInput = {
  event: BotEvent
  eventAt: number
  now: number
  confirm: boolean
  checkFailed: boolean
}

/**
 * Что показать сейчас.
 * Активный ход (думает, печатает, ошибка, инструмент) важнее ожидания и скуки.
 * done держится ~2 с и становится idle. Долгая тишина — bored.
 * Упавшая проверка — bug, но только когда ход уже не занимает лицо.
 */
export function visibleState(input: FaceInput): Avatar3dState {
  const face = stateForEvent(input.event)
  const age = input.now - input.eventAt
  if (input.event.kind === 'done') {
    if (age < DONE_HOLD_MS) {
      return 'done'
    }
  } else if (face && face !== 'idle' && face !== 'bored') {
    return face
  }
  if (input.checkFailed) {
    return 'bug'
  }
  if (input.confirm) {
    return 'wait'
  }
  if (input.event.kind === 'quiet' || age >= BORED_AFTER_MS) {
    return 'bored'
  }
  return 'idle'
}

/** Последний инструмент хода, у которого есть поза. http_request позу не даёт. */
export function faceForTools(names: readonly string[]): Avatar3dState | null {
  let face: Avatar3dState | null = null
  for (const name of names) {
    const next = stateForEvent({ kind: 'tool', name })
    if (next && isAvatar3dState(next)) {
      face = next
    }
  }
  return face
}
