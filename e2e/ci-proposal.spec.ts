/**
 * FILE: e2e/ci-proposal.spec.ts
 * НАЗНАЧЕНИЕ: карточка предложения показывает итог CI без сырого ответа GitHub.
 * Предложение уже applied: сеть и токен не нужны. Маркер токена на странице не появляется.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { stringify } from 'yaml'
import { boot, origin } from './harness'

test.use({ viewport: { width: 1440, height: 900 } })

test('карточка показывает красный CI и не показывает токен', async ({ page }) => {
  const project = mkdtempSync(path.join(process.cwd(), 'data', 'e2e-ci-proj-'))
  const home = mkdtempSync(path.join(process.cwd(), 'data', 'e2e-ci-'))
  const token = `gh${'p_'}${'e2e'.repeat(8)}`
  mkdirSync(path.join(project, 'src'), { recursive: true })
  writeFileSync(path.join(project, 'note.txt'), 'old\n')
  const config = {
    schema_version: 1,
    owner: { name: 'Ника', confirms_merge: true },
    data_dir: 'data',
    delivery: 'clipboard',
    bots: [{
      id: 'nora',
      name: 'Нора',
      role: 'справка',
      instructions: 'Коротко.',
      provider: 'deepseek',
      model: 'deepseek-chat',
      base_url: 'http://127.0.0.1:9/v1',
      api_key_env: 'DEEPSEEK_API_KEY',
    }],
    projects: [{
      id: 'demo-keys',
      title: 'Demo Keys',
      lead: 'nora',
      owner: 'owner',
      merge_executor: 'nora',
      source: { files: { path: project } },
      chats: [{
        id: 'build',
        title: 'Сборка',
        lead: 'nora',
        members: ['nora'],
        rules: { do: 'код', dont: 'чужое' },
        context: [],
        economy: { wake: 'mentioned_only', reply_limit: 'short' },
      }],
    }],
    economy: { defaults: { wake: 'mentioned_only', reply_limit: 'short', max_wakes_per_task: 3 }, stale_after_hours: 6 },
  }
  const proposals = path.join(home, 'data', 'proposals')
  mkdirSync(path.join(proposals, 'pci-red'), { recursive: true })
  writeFileSync(path.join(home, 'config.yaml'), stringify(config))
  const sha = 'a'.repeat(64)
  writeFileSync(path.join(proposals, 'pci-red.json'), `${JSON.stringify({
    schema_version: 1,
    id: 'pci-red',
    project: 'demo-keys',
    bot: 'nora',
    summary: 'правка с проверкой',
    state: 'applied',
    patch_sha256: sha,
    mode: 'files',
    files: [{ path: 'note.txt', base_sha256: 'b'.repeat(64), post_sha256: 'c'.repeat(64) }],
    history: [{ state: 'applied', at: '2026-12-02T12:00:00.000Z', by: 'Ника', why: 'apply' }],
    ci: { status: 'failed', detail: 'упала: build' },
  }, null, 2)}\n`)
  writeFileSync(path.join(proposals, 'pci-red', 'patch.diff'), '--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-old\n+new\n')
  const configPath = path.relative(process.cwd(), path.join(home, 'config.yaml')).split(path.sep).join('/')
  const server = await boot(configPath, undefined, { GITHUB_TOKEN: token, DEEPSEEK_API_KEY: 'demo-deepseek-key' })
  try {
    const base = origin(server.port)
    await page.goto(base)
    await page.getByTestId('proposals').click()
    await page.getByTestId('proposal-item').first().click()
    const ci = page.getByTestId('proposal-ci')
    await expect(ci).toBeVisible()
    await expect(ci).toHaveAttribute('data-ci', 'failed')
    await expect(ci).toContainText('CI: красный')
    await expect(ci).toContainText('упала: build')
    expect(await page.content()).not.toContain(token)
    const body = await (await page.request.get(`${base}/api/proposals?project=demo-keys`)).json() as { proposals: Array<{ ci: { detail: string } | null }> }
    expect(JSON.stringify(body).includes(token)).toBe(false)
    expect(body.proposals[0]?.ci?.detail).toBe('упала: build')
    expect(server.logs().includes(token)).toBe(false)
  } finally {
    await server.stop()
    rmSync(home, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})
