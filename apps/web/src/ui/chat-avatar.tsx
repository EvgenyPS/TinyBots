/**
 * FILE: apps/web/src/ui/chat-avatar.tsx
 * НАЗНАЧЕНИЕ: аватар бота в чате. 3D, если можно; иначе текущий SVG со статичной позой.
 * ВХОД: id из 12, цвет палитры, состояние референса, размер.
 * ВЫХОД: слот. data-state — имя 3D-состояния, data-renderer — webgl или svg.
 * Мастер и загрузку этот файл не трогает. three.js сюда не импортируется напрямую.
 */

import { useEffect, useRef, useState } from 'react'
import manifest from '../avatars/manifest.json'
import { dropSlot, setStageTheme, subscribeStage, syncSlot } from '../avatars3d/stage'
import { prefersStaticAvatar, svgStateFor, type Avatar3dState } from '../avatars3d/states'
import { BotAvatar } from './bot-avatar'

const PALETTE = manifest.palette as Record<string, { mid: string }>

export function paletteHex(color: string | null): string | null {
  if (!color) {
    return null
  }
  return PALETTE[color]?.mid ?? null
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = (): void => {
      setReduced(query.matches)
    }
    apply()
    query.addEventListener('change', apply)
    return () => {
      query.removeEventListener('change', apply)
    }
  }, [])
  return reduced
}

export function ChatAvatar(props: {
  id: string
  color: string | null
  state: Avatar3dState
  size: number
  theme: 'dark' | 'light'
  testId?: string
}) {
  const host = useRef<HTMLSpanElement>(null)
  const key = useRef(`av-${Math.random().toString(36).slice(2, 10)}`)
  const reduced = useReducedMotion()
  const [webgl, setWebgl] = useState(false)
  const staticFace = prefersStaticAvatar({ reducedMotion: reduced, webgl })

  useEffect(() => {
    setStageTheme(props.theme)
  }, [props.theme])

  useEffect(() => subscribeStage((mode) => {
    setWebgl(mode === 'webgl')
  }), [])

  useEffect(() => {
    const element = host.current
    if (!element || reduced) {
      dropSlot(key.current)
      return
    }
    let live = true
    void syncSlot({
      key: key.current,
      element,
      id: props.id,
      colorHex: paletteHex(props.color),
      state: props.state,
    }).then((mode) => {
      if (live) {
        setWebgl(mode === 'webgl')
      }
    })
    return () => {
      live = false
      dropSlot(key.current)
    }
  }, [reduced, props.id, props.color, props.state])

  const renderer = staticFace ? 'svg' : 'webgl'
  return (
    <span
      ref={host}
      className={staticFace ? 'tb-av3d-slot tb-av-still' : 'tb-av3d-slot'}
      style={{ width: props.size, height: props.size }}
      data-testid={props.testId}
      data-state={props.state}
      data-renderer={renderer}
      data-avatar={props.id}
    >
      {staticFace ? (
        <BotAvatar id={props.id} color={props.color} state={svgStateFor(props.state)} size={props.size} />
      ) : null}
    </span>
  )
}
