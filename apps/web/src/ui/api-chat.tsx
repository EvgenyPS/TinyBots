/**
 * FILE: apps/web/src/ui/api-chat.tsx
 * НАЗНАЧЕНИЕ: переписка со своим ботом в пульте и подсветка его реплик.
 * ВХОД: id бота, токен записи, цвет аватара, тема. История приходит с сервера.
 * ВЫХОД: сообщения текстом и событие позы для аватара в шапке чата.
 * HTML и javascript: из ответа не становятся разметкой.
 * Ход — один JSON. Пока он идёт, поза «думаю»; текст ответа коротко «печатаю», потом «готово».
 */

import { useEffect, useRef, useState } from 'react'
import { messageChrome } from '../avatars3d/contrast'
import {
  DONE_HOLD_MS,
  faceForTools,
  stateForEvent,
  TOOL_HOLD_MS,
  TYPE_HOLD_MS,
  type BotEvent,
} from '../avatars3d/state-for-event'

type Line = { role: 'user' | 'assistant'; text: string }

function linesOf(value: unknown): Line[] {
  if (!value || typeof value !== 'object') {
    return []
  }
  const messages = (value as { messages?: unknown }).messages
  if (!Array.isArray(messages)) {
    return []
  }
  const lines: Line[] = []
  for (const item of messages) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const row = item as { role?: unknown; text?: unknown }
    if ((row.role === 'user' || row.role === 'assistant') && typeof row.text === 'string') {
      lines.push({ role: row.role, text: row.text })
    }
  }
  return lines
}

function toolNames(value: unknown): string[] {
  if (!value || typeof value !== 'object') {
    return []
  }
  const tools = (value as { tools?: unknown }).tools
  if (!Array.isArray(tools)) {
    return []
  }
  return tools.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

export function ApiChat(props: {
  botId: string
  botName: string
  csrf: string
  projectId: string
  chatId: string
  theme: 'dark' | 'light'
  avatarColor: string | null
  onDone: () => void
  onLive: (event: BotEvent) => void
}) {
  const [lines, setLines] = useState<Line[]>([])
  const [text, setText] = useState('')
  const [usage, setUsage] = useState('нет данных')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const live = useRef(props.onLive)
  const gen = useRef(0)
  live.current = props.onLive

  function show(event: BotEvent): void {
    live.current(event)
  }

  useEffect(() => {
    show({ kind: 'idle' })
    let cancelled = false
    const query = new URLSearchParams({ bot: props.botId, project: props.projectId, chat: props.chatId })
    fetch(`/api/chat?${query.toString()}`, { cache: 'no-store' })
      .then(async (res) => {
        const body: unknown = await res.json()
        if (cancelled) {
          return
        }
        setLines(linesOf(body))
        if (body && typeof body === 'object' && typeof (body as { usage_label?: unknown }).usage_label === 'string') {
          setUsage((body as { usage_label: string }).usage_label)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('История не открылась')
        }
      })
    return () => {
      cancelled = true
    }
  }, [props.botId, props.projectId, props.chatId])

  async function send(): Promise<void> {
    const message = text.trim()
    if (message.length === 0 || busy) {
      return
    }
    const mine = ++gen.current
    setBusy(true)
    setError(null)
    show({ kind: 'await_token' })
    setLines((prev) => [...prev, { role: 'user', text: message }])
    setText('')
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': props.csrf,
        },
        body: JSON.stringify({
          bot: props.botId,
          text: message,
          project: props.projectId,
          chat: props.chatId,
        }),
      })
      const body: unknown = await res.json()
      if (mine !== gen.current) {
        return
      }
      if (body && typeof body === 'object' && (body as { ok?: unknown }).ok === true) {
        setLines(linesOf(body))
        const label = (body as { usage_label?: unknown }).usage_label
        setUsage(typeof label === 'string' ? label : 'нет данных')
        setBusy(false)
        props.onDone()
        const names = toolNames(body)
        const toolFace = faceForTools(names)
        if (toolFace) {
          const name = [...names].reverse().find((item) => stateForEvent({ kind: 'tool', name: item }) === toolFace)
          if (name) {
            show({ kind: 'tool', name })
            await wait(TOOL_HOLD_MS)
          }
        }
        if (mine !== gen.current) {
          return
        }
        show({ kind: 'stream_text' })
        await wait(TYPE_HOLD_MS)
        if (mine !== gen.current) {
          return
        }
        show({ kind: 'done' })
        await wait(DONE_HOLD_MS)
        if (mine !== gen.current) {
          return
        }
        show({ kind: 'idle' })
        return
      }
      const messageText = body && typeof body === 'object' && typeof (body as { message?: unknown }).message === 'string'
        ? (body as { message: string }).message
        : 'Сообщение не ушло'
      setError(messageText)
      show({ kind: 'error' })
    } catch {
      if (mine === gen.current) {
        setError('Пульт не ответил')
        show({ kind: 'error' })
      }
    } finally {
      if (mine === gen.current) {
        setBusy(false)
      }
    }
  }

  const chrome = messageChrome(props.avatarColor, props.theme)

  return (
    <section className="api-chat" data-testid="api-chat" data-bot={props.botId}>
      <h3>Чат {props.botName}</h3>
      <div className="api-log" data-testid="api-chat-log">
        {lines.length === 0 ? <p className="sub">Сообщений пока нет.</p> : null}
        {lines.map((line, index) => (
          <p
            key={`${line.role}-${index}`}
            className={line.role === 'assistant' ? 'api-line is-bot' : 'api-line'}
            data-role={line.role}
            data-highlight={line.role === 'assistant' ? '1' : undefined}
            style={line.role === 'assistant' ? {
              borderLeftColor: chrome.bar,
              background: chrome.background,
              color: chrome.ink,
            } : undefined}
          >
            {line.text}
          </p>
        ))}
      </div>
      <p className="sub" data-testid="api-usage">{usage}</p>
      {error ? <p className="brief-error" data-testid="api-chat-error">{error}</p> : null}
      <form
        className="api-form"
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <input
          data-testid="api-chat-input"
          value={text}
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="btn primary" data-testid="api-chat-send" disabled={busy}>Отправить</button>
      </form>
    </section>
  )
}
