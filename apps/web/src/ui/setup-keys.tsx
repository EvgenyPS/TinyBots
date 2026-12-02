/**
 * FILE: apps/web/src/ui/setup-keys.tsx
 * НАЗНАЧЕНИЕ: шаг «Ключи». Один ключ на провайдера, тот же POST /api/secrets, что окно «Ключи».
 * ВХОД: csrf и какие провайдеры включены. ВЫХОД: пометки «сохранён» без значения ключа в state.
 * Поле неконтролируемое: значение живёт в DOM и очищается после ответа. Сеть к провайдеру не ходим.
 */

import { CheckCircleIcon, EyeIcon, EyeSlashIcon, KeyIcon, ShieldCheckIcon } from '@heroicons/react/24/outline'
import { useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { PROVIDER_KEY_ENV, PROVIDER_LABEL, listedModels, presetBaseUrl, sharedKeyEnv } from './bot-presets'
import { ProviderIcon } from './provider-icon'

export type KeyId = 'deepseek' | 'qwen' | 'xai' | 'other'

export type KeyState = 'idle' | 'checking' | 'saved' | 'missing'

const ORDER: KeyId[] = ['deepseek', 'qwen', 'xai', 'other']

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') {
      return null
    }
    return parsed.hostname
  } catch {
    return null
  }
}

export function KeysStep({
  csrf,
  enabled,
  setEnabled,
  status,
  setStatus,
  otherBaseUrl,
  otherKeyEnv,
  setOther,
}: {
  csrf: string
  enabled: Record<KeyId, boolean>
  setEnabled: (id: KeyId, on: boolean) => void
  status: Record<KeyId, KeyState>
  setStatus: (id: KeyId, next: KeyState) => void
  otherBaseUrl: string
  otherKeyEnv: string
  setOther: (patch: { otherBaseUrl?: string; otherKeyEnv?: string }) => void
}) {
  const fields = useRef<Partial<Record<KeyId, HTMLInputElement | null>>>({})
  const [shown, setShown] = useState<Partial<Record<KeyId, boolean>>>({})
  const [note, setNote] = useState<Partial<Record<KeyId, string>>>({})

  async function check(id: KeyId) {
    const name = sharedKeyEnv(id, otherKeyEnv)
    const base = id === 'other' ? otherBaseUrl.trim() : presetBaseUrl(id)
    if (id === 'other' && !base.startsWith('https://')) {
      setNote((prev) => ({ ...prev, other: 'Адрес должен начинаться с https://. http и другие схемы не принимаются.' }))
      return
    }
    const host = hostOf(base)
    if (!host) {
      setNote((prev) => ({ ...prev, [id]: 'Адрес API не подходит для ключа.' }))
      return
    }
    const input = fields.current[id]
    const value = input?.value ?? ''
    setStatus(id, 'checking')
    setNote((prev) => ({ ...prev, [id]: '' }))
    try {
      if (value.trim().length > 0) {
        const saved = await fetch('/api/secrets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({
            name,
            description: `Ключ ${PROVIDER_LABEL[id] ?? id}`,
            header: 'Authorization',
            body: true,
            allow: [{ host, methods: ['POST'] }],
            bots: [],
            value,
            replace: status[id] === 'saved',
          }),
        })
        const savedBody: unknown = await saved.json()
        if (input) {
          input.value = ''
        }
        const echoed = JSON.stringify(savedBody)
        if (value && echoed.includes(value)) {
          setStatus(id, 'missing')
          setNote((prev) => ({ ...prev, [id]: 'Ответ сервера отклонён.' }))
          return
        }
        if (!saved.ok) {
          const error = savedBody && typeof savedBody === 'object' && 'error' in savedBody ? String((savedBody as { error?: unknown }).error) : ''
          setStatus(id, 'missing')
          setNote((prev) => ({
            ...prev,
            [id]: error === 'short' ? 'Значение короче 8 символов' : error === 'store' ? 'Хранилище ключей не ответило' : 'Ключ не записался',
          }))
          return
        }
      } else if (input) {
        input.value = ''
      }
      // Проверка принимает только три встроенных имени. «Другой» уже записан через POST /api/secrets.
      if (name !== 'DEEPSEEK_API_KEY' && name !== 'QWEN_API_KEY' && name !== 'XAI_API_KEY') {
        setStatus(id, value.trim().length > 0 ? 'saved' : status[id])
        if (value.trim().length === 0) {
          setNote((prev) => ({ ...prev, [id]: 'Проверка принимает только DEEPSEEK_API_KEY, QWEN_API_KEY и XAI_API_KEY.' }))
        }
        return
      }
      const checked = await fetch('/api/secrets/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ name }),
      })
      const body: unknown = await checked.json()
      const text = JSON.stringify(body)
      if (value && text.includes(value)) {
        setStatus(id, 'missing')
        setNote((prev) => ({ ...prev, [id]: 'Ответ сервера отклонён.' }))
        return
      }
      const ok = body && typeof body === 'object' && (body as { ok?: unknown }).ok === true
      setStatus(id, ok ? 'saved' : 'missing')
      if (!ok) {
        setNote((prev) => ({ ...prev, [id]: 'Ключ ещё не сохранён' }))
      }
    } catch {
      if (input) {
        input.value = ''
      }
      setStatus(id, 'missing')
      setNote((prev) => ({ ...prev, [id]: 'Лаунчер не ответил' }))
    }
  }

  return (
    <div className="flex flex-col gap-3.5">
      {ORDER.map((id) => {
        const on = enabled[id]
        const name = sharedKeyEnv(id, otherKeyEnv)
        const models = listedModels(id)
        const state = status[id]
        return (
          <section key={id} className={on ? 'flex flex-col gap-3 rounded-2xl border border-border bg-card p-4' : 'flex items-center gap-3 rounded-2xl border border-border px-4 py-3'} data-testid={`provider-card-${id}`}>
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-items-center rounded-xl bg-accent text-accent-foreground [&_svg]:size-6">
                <ProviderIcon id={id} />
              </span>
              <div className="min-w-0 flex-1">
                <b>{PROVIDER_LABEL[id]}</b>
                {!on ? <p className="text-xs text-muted-foreground">{id === 'other' ? 'Любой OpenAI-совместимый адрес' : 'Модели появятся после проверки ключа'}</p> : null}
              </div>
              <Switch data-testid={`provider-toggle-${id}`} checked={on} label="Подключить" onChange={(event) => setEnabled(id, event.target.checked)} />
            </div>
            {on ? (
              <div className="flex flex-col gap-2">
                {id === 'other' ? (
                  <div className="wz-pair">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="other-base">Адрес API (base_url)</Label>
                      <Input id="other-base" className="wz-mono" data-testid="other-base-url" value={otherBaseUrl} autoComplete="off" aria-invalid={note.other?.includes('https') ? true : undefined} onChange={(event) => setOther({ otherBaseUrl: event.target.value })} />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="other-key-name">Имя переменной ключа</Label>
                      <Input id="other-key-name" className="wz-mono" data-testid="other-key-env" value={otherKeyEnv} autoComplete="off" onChange={(event) => setOther({ otherKeyEnv: event.target.value })} />
                    </div>
                  </div>
                ) : null}
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold">Ключ</span>
                  <Badge variant="mono" className="wz-mono">{name || PROVIDER_KEY_ENV[id]}</Badge>
                </div>
                {state === 'saved' ? (
                  <div className="flex h-10 items-center gap-2 rounded-md border border-[var(--ok-border)] bg-[var(--ok-bg)] px-3 text-sm" data-testid={`key-status-${id}`} role="status">
                    <CheckCircleIcon className="size-4 text-[var(--ok)]" />
                    <span>Сохранён в «Ключах»</span>
                    <span className="tracking-widest">••••••••</span>
                    <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setStatus(id, 'idle')}>Заменить</Button>
                  </div>
                ) : (
                  <div className={state === 'checking' ? 'tb-beam flex gap-2' : 'flex gap-2'} data-run={state === 'checking' ? '' : undefined}>
                    <div className="relative min-w-0 flex-1">
                      <input
                        ref={(node) => { fields.current[id] = node }}
                        type={shown[id] ? 'text' : 'password'}
                        className="flex h-9 w-full rounded-md border border-input bg-card px-3 pr-10 text-sm text-foreground shadow-[var(--wz-shadow)]"
                        data-testid={`key-input-${id}`}
                        autoComplete="off"
                        spellCheck={false}
                        autoCapitalize="off"
                        placeholder="Вставьте ключ"
                        readOnly={state === 'checking'}
                        aria-describedby={`key-status-${id}`}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            event.stopPropagation()
                            void check(id)
                          }
                        }}
                      />
                      <Button type="button" variant="ghost" size="icon-sm" className="absolute top-0.5 right-0.5" aria-pressed={shown[id] === true} aria-label={shown[id] ? 'Скрыть ключ' : 'Показать ключ'} onClick={() => setShown((prev) => ({ ...prev, [id]: !prev[id] }))}>
                        {shown[id] ? <EyeSlashIcon className="size-4" /> : <EyeIcon className="size-4" />}
                      </Button>
                    </div>
                    <Button type="button" variant="secondary" data-testid={`key-check-${id}`} disabled={state === 'checking'} onClick={() => void check(id)}>
                      {state === 'checking' ? 'Проверяем…' : 'Проверить'}
                    </Button>
                  </div>
                )}
                <p id={`key-status-${id}`} className="flex min-h-5 items-center gap-1.5 text-[13px] text-muted-foreground" role="status" data-testid={state === 'saved' ? undefined : `key-status-${id}`}>
                  {state === 'checking' ? <span className="tb-spin inline-block size-4" /> : <KeyIcon className="size-3.5" />}
                  {state === 'checking' ? `Проверяем у ${PROVIDER_LABEL[id]}…` : null}
                  {state === 'saved' ? 'Ключ сохранён · проверка подключится с обновлением моделей' : null}
                  {state === 'idle' ? 'Ключ ещё не проверен' : null}
                  {state === 'missing' ? (note[id] || 'Ключ ещё не сохранён') : null}
                </p>
                {state === 'saved' ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {models.map((model) => <span key={model} className="wz-mono inline-flex h-[22px] items-center rounded-full border border-border bg-muted px-2 text-[11.5px]">{model}</span>)}
                    <Badge data-testid={`models-stale-${id}`}>{models.length > 0 ? 'список не обновлён' : 'список не обновлён · укажите модель на шаге «Команда»'}</Badge>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        )
      })}
      <p className="rounded-xl border border-border px-4 py-3 text-[13px] text-muted-foreground">Grok Bot · Без ключа, всегда доступен. Папку проекта не видит. <Badge>готов</Badge></p>
      <p className="flex gap-2 rounded-xl bg-muted px-3.5 py-3 text-[12.5px] text-muted-foreground">
        <ShieldCheckIcon className="mt-0.5 size-4 shrink-0" />
        Ключ не попадает в лог, адрес страницы и config.yaml. Поле проверяет, что ключ сохранён, и сразу очищается. Поменять ключ можно в окне «Ключи».
      </p>
    </div>
  )
}
