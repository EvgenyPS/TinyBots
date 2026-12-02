/**
 * FILE: apps/server/src/llm/format.ts
 * НАЗНАЧЕНИЕ: схема ответа хода по задаче. Это тот же statusSchema, не вторая ручная схема.
 * ВХОД: zod-объект сдачи.
 * ВЫХОД: response_format json_schema для OpenAI-совместимого chat/completions.
 * Провайдер без этого поля получает один повтор без схемы, проверку делает сервер.
 */

import { statusSchema } from '@tinybots/schema'
import { toJSONSchema } from 'zod'

export type ResponseFormat = {
  type: 'json_schema'
  json_schema: {
    name: string
    strict: boolean
    schema: Record<string, unknown>
  }
}

export function statusResponseFormat(): ResponseFormat {
  const raw = toJSONSchema(statusSchema, { target: 'draft-07', reused: 'inline', io: 'input' })
  const schema = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>
  delete schema.$schema
  return {
    type: 'json_schema',
    json_schema: {
      name: 'status_report',
      strict: true,
      schema,
    },
  }
}
