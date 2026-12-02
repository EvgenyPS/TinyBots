/**
 * FILE: apps/server/src/llm/context.ts
 * НАЗНАЧЕНИЕ: уложить ход в лимит контекста бота.
 * ВХОД: системный текст, старая переписка и новый ход пользователя.
 * ВЫХОД: сообщения для chat/completions. Системный промпт и последний ход остаются всегда.
 * Оценка грубая: 4 символа на токен. Это потолок отправки, не счёт провайдера.
 */

import type { ChatTurnMessage } from './client.js'

export type ContextLine = {
  role: ChatTurnMessage['role']
  content: string
  tool_call_id?: string
  tool_calls?: ChatTurnMessage['tool_calls']
}

/** 4 символа ≈ 1 токен. Пустая реплика всё равно занимает место в списке. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4))
}

function cost(message: ContextLine): number {
  let text = message.content
  if (message.tool_calls) {
    for (const call of message.tool_calls) {
      text += call.name
      text += call.arguments
    }
  }
  return estimateTokens(text)
}

function sum(list: readonly ContextLine[]): number {
  let total = 0
  for (const message of list) {
    total += cost(message)
  }
  return total
}

/**
 * Старые реплики снимаются с начала, пока оценка не влезет в limit.
 * Ведущие system и хвост от последнего user (сам ход, ответы и tool) не выкидываем,
 * даже если вдвоём они уже больше лимита.
 */
export function trimContext(messages: readonly ContextLine[], limit: number): ContextLine[] {
  if (messages.length === 0) {
    return []
  }
  let index = 0
  const system: ContextLine[] = []
  while (index < messages.length && messages[index]?.role === 'system') {
    const row = messages[index]
    if (!row) {
      break
    }
    system.push(row)
    index += 1
  }
  const rest = messages.slice(index)
  if (rest.length === 0) {
    return [...system]
  }
  let turnAt = rest.length - 1
  for (let cursor = rest.length - 1; cursor >= 0; cursor -= 1) {
    if (rest[cursor]?.role === 'user') {
      turnAt = cursor
      break
    }
  }
  const older = rest.slice(0, turnAt)
  const turn = rest.slice(turnAt)
  let drop = 0
  while (drop < older.length && sum(system) + sum(older.slice(drop)) + sum(turn) > limit) {
    drop += 1
  }
  return [...system, ...older.slice(drop), ...turn]
}

export function buildModelMessages(input: {
  system: string
  history: readonly { role: 'user' | 'assistant'; text: string }[]
  user: string
  limit: number
}): ChatTurnMessage[] {
  const draft: ContextLine[] = [
    { role: 'system', content: input.system },
    ...input.history.map((message) => ({ role: message.role, content: message.text })),
    { role: 'user', content: input.user },
  ]
  return trimContext(draft, input.limit)
}
