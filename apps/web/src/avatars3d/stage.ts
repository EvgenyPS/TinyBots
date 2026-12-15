/**
 * FILE: apps/web/src/avatars3d/stage.ts
 * НАЗНАЧЕНИЕ: один canvas на все 3D-аватары чата. three.js грузится только с этим модулем.
 * ВХОД: слоты — элемент, id, цвет, состояние.
 * ВЫХОД: кадры в ножницах. Вкладка скрыта или слотов нет — кадр не рисуется.
 * Если контекст не поднялся, подписчики получают svg и рисуют BotAvatar.
 */

import type { Avatar3dState } from './states'

export type StageSlot = {
  key: string
  element: HTMLElement
  id: string
  colorHex: string | null
  state: Avatar3dState
}

export type StageMode = 'webgl' | 'svg'

type Engine = {
  setTheme: (theme: 'light' | 'dark') => void
  setSlots: (slots: StageSlot[]) => void
  tick: (now: number) => boolean
  resize: () => void
  dispose: () => void
}

const slots = new Map<string, StageSlot>()
const listeners = new Set<(mode: StageMode) => void>()

let mode: StageMode | 'pending' = 'pending'
let booting: Promise<StageMode> | null = null
let engine: Engine | null = null
let canvas: HTMLCanvasElement | null = null
let raf = 0
let theme: 'dark' | 'light' = 'dark'

function tell(next: StageMode): void {
  mode = next
  for (const listener of listeners) {
    listener(next)
  }
}

function paint(): void {
  if (!engine) {
    return
  }
  engine.setTheme(theme)
  engine.setSlots([...slots.values()])
  if (canvas) {
    canvas.style.visibility = slots.size === 0 ? 'hidden' : 'visible'
  }
}

function frame(now: number): void {
  raf = window.requestAnimationFrame(frame)
  if (!engine || document.hidden || slots.size === 0) {
    return
  }
  paint()
  if (!engine.tick(now)) {
    stop(true)
    tell('svg')
  }
}

function stop(dropCanvas: boolean): void {
  if (raf !== 0) {
    window.cancelAnimationFrame(raf)
    raf = 0
  }
  engine?.dispose()
  engine = null
  if (dropCanvas && canvas) {
    canvas.remove()
    canvas = null
  }
}

async function boot(): Promise<StageMode> {
  if (mode === 'webgl' || mode === 'svg') {
    return mode
  }
  if (booting) {
    return booting
  }
  booting = (async () => {
    const surface = document.createElement('canvas')
    surface.className = 'tb-av3d'
    surface.setAttribute('aria-hidden', 'true')
    document.body.appendChild(surface)
    canvas = surface
    try {
      const mod = await import('./engine') as { createEngine: (node: HTMLCanvasElement) => Engine | null }
      const created = mod.createEngine(surface)
      if (!created) {
        surface.remove()
        canvas = null
        tell('svg')
        return 'svg'
      }
      engine = created
      engine.setTheme(theme)
      raf = window.requestAnimationFrame(frame)
      tell('webgl')
      return 'webgl'
    } catch {
      surface.remove()
      canvas = null
      tell('svg')
      return 'svg'
    }
  })()
  return booting
}

export function subscribeStage(listener: (mode: StageMode) => void): () => void {
  listeners.add(listener)
  if (mode === 'webgl' || mode === 'svg') {
    listener(mode)
  }
  return () => {
    listeners.delete(listener)
  }
}

export function setStageTheme(next: 'dark' | 'light'): void {
  theme = next
  engine?.setTheme(next)
}

export function syncSlot(slot: StageSlot): Promise<StageMode> {
  slots.set(slot.key, slot)
  paint()
  return boot()
}

export function dropSlot(key: string): void {
  slots.delete(key)
  paint()
}
