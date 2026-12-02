/**
 * FILE: apps/server/src/secrets/check.ts
 * НАЗНАЧЕНИЕ: этап 1 проверки ключа в мастере 0.3.4.
 * ВХОД: имя переменной. Сеть не трогаем, список моделей не отдаём.
 * ВЫХОД: { ok: true }, если ключ уже лежит в хранилище ОС или в окружении,
 * иначе { ok: false, code: "missing" }. Само значение в ответ и в журнал не попадает.
 * Живой запрос /models — версия 0.3.5.
 */

import { API_KEY_ENV_PATTERN } from '@tinybots/schema'
import { z } from 'zod'
import { osSecretIsSet } from '../llm/os-secret.js'

const bodySchema = z.strictObject({
  name: z.string(),
})

export type SecretCheckReply = {
  status: 200 | 422
  body: { ok: true } | { ok: false; code: 'missing' } | { ok: false; error: 'invalid' }
}

function envHas(name: string, env: NodeJS.ProcessEnv): boolean {
  const value = env[name]
  return typeof value === 'string' && value.trim().length > 0
}

export async function checkSecret(
  payload: unknown,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SecretCheckReply> {
  const parsed = bodySchema.safeParse(payload)
  if (!parsed.success) {
    return { status: 422, body: { ok: false, error: 'invalid' } }
  }
  if (!API_KEY_ENV_PATTERN.test(parsed.data.name)) {
    return { status: 200, body: { ok: false, code: 'missing' } }
  }
  // Сначала окружение: значение никуда не копируем, только смотрим, что строка не пустая.
  if (envHas(parsed.data.name, env)) {
    return { status: 200, body: { ok: true } }
  }
  let inStore = false
  try {
    inStore = await osSecretIsSet(parsed.data.name)
  } catch {
    inStore = false
  }
  if (inStore) {
    return { status: 200, body: { ok: true } }
  }
  return { status: 200, body: { ok: false, code: 'missing' } }
}
