/**
 * FILE: packages/schema/src/lease.test.ts
 * НАЗНАЧЕНИЕ: старая карточка без брони валидна, бронь и CI — необязательные поля.
 */

import { expect, test } from 'vitest'
import { proposalSchema, taskSchema } from './index.js'

const task = {
  schema_version: 1,
  updated_at: '2026-11-19T09:15:00Z',
  id: 'task-01',
  project: 'demo-keys',
  chat: 'build',
  assignee: 'nora',
  goal: 'Собрать справку',
  inputs: [{ kind: 'path', value: 'src/app.txt' }],
  output: 'короткая записка',
  done_when: 'записка на месте',
  out_of_scope: 'чужие чаты',
  reply_limit: 'short',
  due: '2026-11-20',
  status: 'working',
}

test('старая задача без lease проходит, бронь с зоной проходит', () => {
  expect(taskSchema.safeParse(task).success).toBe(true)
  const leased = taskSchema.safeParse({
    ...task,
    lease: { holder: 'nora', until: '2026-12-02T12:15:00.000Z' },
  })
  expect(leased.success).toBe(true)
  expect(taskSchema.safeParse({ ...task, lease: { holder: 'Nora', until: '2026-12-02T12:15:00.000Z' } }).success).toBe(false)
  expect(taskSchema.safeParse({ ...task, lease: { holder: 'nora', until: '2026-12-02 12:15:00' } }).success).toBe(false)
})

test('старое предложение без ci проходит', () => {
  const proposal = {
    schema_version: 1,
    id: 'p1',
    project: 'demo-keys',
    bot: 'nora',
    summary: 'правка',
    state: 'applied',
    patch_sha256: 'a'.repeat(64),
    mode: 'git',
    files: [{ path: 'note.txt', base_sha256: 'b'.repeat(64), post_sha256: 'c'.repeat(64) }],
    history: [{ state: 'applied', at: '2026-12-02T12:00:00.000Z', by: 'owner', why: 'apply' }],
    git: {
      object_format: 'sha1',
      head_ref: 'refs/heads/main',
      head_commit: 'd'.repeat(40),
      branch: 'tinybots/proposal-p1',
      tree: null,
      commit: 'e'.repeat(40),
    },
  }
  expect(proposalSchema.safeParse(proposal).success).toBe(true)
  expect(proposalSchema.safeParse({
    ...proposal,
    ci: { status: 'failed', detail: 'упала: build' },
  }).success).toBe(true)
  expect(proposalSchema.safeParse({
    ...proposal,
    ci: { status: 'green', detail: 'ok' },
  }).success).toBe(false)
})
