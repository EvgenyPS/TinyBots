/**
 * FILE: apps/server/src/llm/context.test.ts
 * НАЗНАЧЕНИЕ: обрезка старых реплик. Системный текст и последний ход остаются.
 */

import { expect, test } from 'vitest'
import { buildModelMessages, estimateTokens, trimContext } from './context.js'

function user(text: string) {
  return { role: 'user' as const, content: text }
}

function assistant(text: string) {
  return { role: 'assistant' as const, content: text }
}

test('оценка токенов: 4 символа на токен, пустая строка не ноль', () => {
  expect(estimateTokens('')).toBe(1)
  expect(estimateTokens('abcd')).toBe(1)
  expect(estimateTokens('abcde')).toBe(2)
})

test('старые реплики снимаются, система и последний ход остаются', () => {
  const system = { role: 'system' as const, content: 'rules' }
  const older = [user('aaaa'), assistant('bbbb'), user('cccc'), assistant('dddd')]
  const turn = [user('последний ход')]
  const kept = trimContext([system, ...older, ...turn], estimateTokens('rules') + estimateTokens('последний ход'))
  expect(kept.map((item) => item.content)).toEqual(['rules', 'последний ход'])
})

test('влезающие недавние реплики остаются, самые старые уходят', () => {
  const system = { role: 'system' as const, content: 's' }
  const messages = [
    system,
    user('1111'),
    assistant('2222'),
    user('3333'),
    assistant('4444'),
    user('now'),
  ]
  const limit = estimateTokens('s') + estimateTokens('3333') + estimateTokens('4444') + estimateTokens('now')
  const kept = trimContext(messages, limit)
  expect(kept.map((item) => item.content)).toEqual(['s', '3333', '4444', 'now'])
})

test('система и последний ход остаются, даже если уже больше лимита', () => {
  const kept = trimContext([
    { role: 'system', content: 'x'.repeat(40) },
    user('старое'),
    user('y'.repeat(40)),
  ], 2)
  expect(kept).toHaveLength(2)
  expect(kept[0]?.role).toBe('system')
  expect(kept[1]?.content).toBe('y'.repeat(40))
})

test('хвост хода с tool не отрезается', () => {
  const kept = trimContext([
    { role: 'system', content: 's' },
    user('давно'),
    user('вопрос'),
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'read', arguments: '{}' }] },
    { role: 'tool', content: 'файл', tool_call_id: 'c1' },
  ], estimateTokens('s') + 1)
  expect(kept.map((item) => item.role)).toEqual(['system', 'user', 'assistant', 'tool'])
  expect(kept[1]?.content).toBe('вопрос')
})

test('сборка запроса кладёт историю между системой и новым ходом', () => {
  const built = buildModelMessages({
    system: 'sys',
    history: [
      { role: 'user', text: 'a'.repeat(80) },
      { role: 'assistant', text: 'b'.repeat(80) },
    ],
    user: 'сейчас',
    limit: estimateTokens('sys') + estimateTokens('сейчас'),
  })
  expect(built.map((item) => item.role)).toEqual(['system', 'user'])
  expect(built[1]?.content).toBe('сейчас')
})
