/**
 * FILE: apps/web/src/avatars3d/states.ts
 * НАЗНАЧЕНИЕ: 28 состояний 3D-аватара и запасной кадр SVG.
 * ВХОД: имя состояния референса.
 * ВЫХОД: то же имя либо одно из шести состояний BotAvatar.
 * Состояния без события остаются в списке: модуль их умеет, чат сам их не включает.
 */

export type SvgAvatarState = 'idle' | 'thinking' | 'talking' | 'happy' | 'error' | 'sleep'

export const AVATAR_3D_STATES = [
  'idle', 'blink', 'look', 'talk', 'done', 'error',
  'joy', 'anger', 'sad', 'insight', 'dance',
  'read', 'type', 'seek', 'think', 'bored', 'wait', 'listen', 'web',
  'code', 'draw', 'music', 'write', 'calc', 'review', 'bug', 'mcp', 'video',
] as const

export type Avatar3dState = (typeof AVATAR_3D_STATES)[number]

const KNOWN = new Set<string>(AVATAR_3D_STATES)

export function isAvatar3dState(value: string): value is Avatar3dState {
  return KNOWN.has(value)
}

/**
 * Статичный SVG, когда 3D не крутится.
 * think → thinking, type и talk → talking, done и joy → happy, error → error, bored → sleep.
 * Остальные позы референса у плоского аватара остаются покоем.
 */
export function svgStateFor(state: Avatar3dState): SvgAvatarState {
  if (state === 'think') {
    return 'thinking'
  }
  if (state === 'type' || state === 'talk') {
    return 'talking'
  }
  if (state === 'done' || state === 'joy') {
    return 'happy'
  }
  if (state === 'error') {
    return 'error'
  }
  if (state === 'bored') {
    return 'sleep'
  }
  return 'idle'
}

/** Reduced-motion и отсутствие WebGL оставляют текущий SVG. */
export function prefersStaticAvatar(input: { reducedMotion: boolean; webgl: boolean }): boolean {
  return input.reducedMotion || !input.webgl
}
