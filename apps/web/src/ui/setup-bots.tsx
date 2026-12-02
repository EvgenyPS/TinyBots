/**
 * FILE: apps/web/src/ui/setup-bots.tsx
 * НАЗНАЧЕНИЕ: шаг «Команда». Карточки и ящик правки одного бота.
 * ВХОД: форма, открытый ящик, общий ключ провайдера. ВЫХОД: те же поля, что были на вкладках.
 * Ключ у бота не вводится: поле имени переменной только показывает общий api_key_env.
 * «Дополнительно» — details: e2e читает .open и жмёт Enter на summary.
 */

import { KeyIcon, PencilSquareIcon, PlusIcon, QuestionMarkCircleIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { useState, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react'
import { Accordion, AccordionContent, AccordionTrigger } from '@/components/ui/accordion'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioCard, RadioGroup } from '@/components/ui/radio-group'
import { Select } from '@/components/ui/select'
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { toast } from '@/components/ui/sonner'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Switch } from '@/components/ui/switch'
import {
  CUSTOM_MODEL,
  PROVIDER_LABEL,
  applyProvider,
  capabilityCeiling,
  contextCeiling,
  contextOptions,
  editBaseUrl,
  editCustomModel,
  formatContext,
  modelSelectValue,
  selectCustomModel,
  selectListedModel,
  sharedKeyEnv,
  showCustomModel,
} from './bot-presets'
import { AVATAR_LIST, AVATAR_PALETTE, BotAvatar, avatarName, colorLabel } from './bot-avatar'
import { chooseInstructionTemplate, instructionTemplateById, INSTRUCTION_TEMPLATES } from './instruction-templates'
import { catalogProvider, type ModelCatalog } from './setup-keys'
import { alignLimits, botIdFieldError, emptyBot, fieldsOf, withFields, type BotForm, type Form } from './setup-model'

const QUICK = INSTRUCTION_TEMPLATES.filter((item) => item.id !== 'custom')

export function TeamStep({
  form,
  sheet,
  setSheet,
  avatarOpen,
  setAvatarOpen,
  layer,
  setForm,
  updateBot,
  writeBot,
  commitBotId,
  idError,
  keyReady,
  catalog,
  onAddKey,
}: {
  form: Form
  sheet: number | null
  setSheet: (index: number | null) => void
  avatarOpen: boolean
  setAvatarOpen: (open: boolean) => void
  layer: HTMLElement | null
  setForm: Dispatch<SetStateAction<Form>>
  updateBot: (botIndex: number, patch: Partial<BotForm>, touchId?: boolean) => void
  writeBot: (botIndex: number, recipe: (bot: BotForm) => BotForm) => void
  commitBotId: (botIndex: number) => void
  idError: string | null
  keyReady: (provider: string) => boolean
  catalog: Partial<Record<string, ModelCatalog>>
  onAddKey: (provider: string) => void
}) {
  const missing = new Map<string, string[]>()
  form.bots.forEach((bot) => {
    if (!bot.api || keyReady(bot.provider) || bot.name.trim().length === 0) {
      return
    }
    const list = missing.get(bot.provider) ?? []
    list.push(bot.name)
    missing.set(bot.provider, list)
  })

  function enableApi(index: number, provider?: string) {
    writeBot(index, (current) => {
      const nextProvider = provider ?? current.provider
      const next = withFields({ ...current, api: true, projectTools: current.projectTools === 'off' ? 'read' : current.projectTools }, applyProvider(fieldsOf(current), nextProvider))
      return next
    })
  }

  function addBot(templateId?: string) {
    if (form.bots.length >= 8) {
      return
    }
    const template = templateId ? instructionTemplateById(templateId) : undefined
    const choice = templateId ? chooseInstructionTemplate({ nextId: templateId, currentText: '', touched: false }) : null
    let bot = emptyBot()
    if (template && choice && choice.kind === 'apply') {
      bot = { ...bot, role: template.title, instructions: choice.text, instructionTemplate: templateId ?? 'custom' }
    }
    const preferred = ['deepseek', 'qwen', 'xai', 'other'].find((id) => keyReady(id))
    if (preferred) {
      bot = withFields({ ...bot, api: true, projectTools: 'read' }, applyProvider(fieldsOf(bot), preferred))
    }
    const index = form.bots.length
    setForm((prev) => ({ ...prev, bots: [...prev.bots, bot] }))
    setAvatarOpen(false)
    setSheet(index)
  }

  function removeBot(index: number) {
    const removed = form.bots[index]
    if (!removed) {
      return
    }
    setForm((prev) => ({ ...prev, bots: prev.bots.filter((_, i) => i !== index) }))
    setSheet(null)
    setAvatarOpen(false)
    toast(`Бот «${removed.name || 'бот'}» убран`, {
      duration: 5000,
      action: {
        label: 'Вернуть',
        onClick: () => setForm((prev) => {
          const next = [...prev.bots]
          next.splice(index, 0, removed)
          return { ...prev, bots: next }
        }),
      },
    })
  }

  return (
    <div className="flex flex-col gap-3.5">
      {[...missing.entries()].map(([provider, names]) => (
        <Alert key={provider} variant="warning" title={`Нет ключа ${PROVIDER_LABEL[provider] ?? provider}`}>
          {names.join(', ')} не ответят, пока ключа нет.
          <Button variant="outline" size="sm" className="mt-2" onClick={() => onAddKey(provider)}>Добавить ключ</Button>
        </Alert>
      ))}
      {form.bots.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-[18px] border border-dashed border-input px-5 py-9 text-center" data-testid="team-empty">
          <h3 className="text-[17px] font-semibold">Пока никого</h3>
          <p className="max-w-[420px] text-sm text-muted-foreground">Начните с готовой роли — поля заполнятся сами. Или соберите своего бота с нуля.</p>
        </div>
      ) : null}
      <div className="grid grid-cols-3 gap-3.5 max-[719px]:grid-cols-1">
        {form.bots.map((bot, index) => (
          <article key={`${bot.id}-${index}`} className="wz-bot-card relative flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-[var(--wz-shadow)]" style={{ ['--i' as string]: index, ['--bot-color' as string]: bot.avatarColor ? undefined : 'var(--primary)' }} data-testid={`bot-card-${index}`}>
            <div className="flex items-center gap-3">
              <span className="grid size-[52px] place-items-center rounded-xl bg-accent">
                {bot.avatarId ? <BotAvatar id={bot.avatarId} color={bot.avatarColor} state="idle" size={40} /> : null}
              </span>
              <div className="min-w-0 flex-1">
                <b className="block truncate text-[15px]">{bot.name || 'Новый бот'}</b>
                <span className="block truncate text-[12.5px] text-muted-foreground">{bot.role || 'роль'}</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Badge variant="mono" className="wz-mono">{bot.api ? `${PROVIDER_LABEL[bot.provider] ?? bot.provider} · ${bot.model || 'своя'}` : 'Grok Bot · без ключа'}</Badge>
              {bot.api && !keyReady(bot.provider) ? <Badge className="border-[var(--warn-bd)] bg-[var(--warn-bg)] text-[var(--warn-fg)]">нет ключа</Badge> : null}
            </div>
            {bot.api ? (
              <p className="flex items-center gap-1 text-xs text-muted-foreground" aria-label={`Использует общий ключ ${PROVIDER_LABEL[bot.provider] ?? bot.provider}`}>
                <KeyIcon className="size-3.5" /> ключ {PROVIDER_LABEL[bot.provider] ?? bot.provider} · общий
              </p>
            ) : null}
            {bot.api ? (
              <ContextPick
                bot={bot}
                testId={`bot-card-context-${index}`}
                slider
                onChange={(contextLimit) => writeBot(index, (current) => alignLimits({ ...current, contextLimit, contextTouched: true }))}
              />
            ) : null}
            {bot.api && !keyReady(bot.provider) ? (
              <Button variant="link" className="justify-start" onClick={() => onAddKey(bot.provider)}>
                <KeyIcon className="size-3.5" /> Добавить ключ {PROVIDER_LABEL[bot.provider] ?? bot.provider}
              </Button>
            ) : null}
            <div className="mt-auto flex gap-1.5">
              <Button variant="outline" size="sm" className="flex-1" data-testid={`bot-edit-${index}`} onClick={() => { setAvatarOpen(false); setSheet(index) }}>
                <PencilSquareIcon className="size-4" /> Изменить
              </Button>
              <Button variant="destructive" size="icon-sm" aria-label={`Убрать ${bot.name || 'бота'}`} onClick={() => removeBot(index)}>
                <TrashIcon className="size-4" />
              </Button>
            </div>
          </article>
        ))}
        {form.bots.length < 8 ? (
          <button type="button" className="flex min-h-[150px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-input bg-muted/40 text-sm font-semibold text-muted-foreground" onClick={() => addBot()}>
            <span className="grid size-10 place-items-center rounded-xl border border-border bg-card"><PlusIcon className="size-5" /></span>
            Добавить бота · {form.bots.length} из 8
          </button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12.5px] font-semibold text-muted-foreground">Быстро добавить:</span>
        {QUICK.map((item) => (
          <Button key={item.id} variant="outline" size="sm" onClick={() => addBot(item.id)}>
            <PlusIcon className="size-3.5" /> {item.title}
          </Button>
        ))}
      </div>
      <Sheet open={sheet !== null} onOpenChange={(open) => { if (!open) { setSheet(null); setAvatarOpen(false) } }}>
        {sheet !== null && form.bots[sheet] ? (
          <BotSheet
            form={form}
            tab={sheet}
            avatarOpen={avatarOpen}
            setAvatarOpen={setAvatarOpen}
            layer={layer}
            updateBot={updateBot}
            writeBot={writeBot}
            commitBotId={commitBotId}
            idError={idError}
            keyReady={keyReady}
            catalog={catalog}
            onAddKey={onAddKey}
            enableApi={enableApi}
            onClose={() => { setSheet(null); setAvatarOpen(false) }}
          />
        ) : null}
      </Sheet>
    </div>
  )
}

function BotSheet({
  form,
  tab,
  avatarOpen,
  setAvatarOpen,
  layer,
  updateBot,
  writeBot,
  commitBotId,
  idError,
  keyReady,
  catalog,
  onAddKey,
  enableApi,
  onClose,
}: {
  form: Form
  tab: number
  avatarOpen: boolean
  setAvatarOpen: (open: boolean) => void
  layer: HTMLElement | null
  updateBot: (botIndex: number, patch: Partial<BotForm>, touchId?: boolean) => void
  writeBot: (botIndex: number, recipe: (bot: BotForm) => BotForm) => void
  commitBotId: (botIndex: number) => void
  idError: string | null
  keyReady: (provider: string) => boolean
  catalog: Partial<Record<string, ModelCatalog>>
  onAddKey: (provider: string) => void
  enableApi: (index: number, provider?: string) => void
  onClose: () => void
}) {
  const [templateOpen, setTemplateOpen] = useState(false)
  const [askTemplate, setAskTemplate] = useState<string | null>(null)
  const [nameError, setNameError] = useState(false)
  // Поповер живёт внутри панели: снаружи модальный ящик клики не принимает.
  const [host, setHost] = useState<HTMLElement | null>(null)
  const popLayer = host ?? layer
  const bot = form.bots[tab]
  if (!bot) {
    return null
  }
  const askingTitle = askTemplate ? instructionTemplateById(askTemplate)?.title : undefined
  const idMessage = botIdFieldError(form.bots, tab)
  const showIdMessage = idError !== null && idMessage !== null && idError === idMessage
  const keyName = sharedKeyEnv(bot.provider, form.otherKeyEnv)

  function pickTemplate(nextId: string) {
    setTemplateOpen(false)
    const choice = chooseInstructionTemplate({
      nextId,
      currentText: bot.instructions,
      touched: bot.instructionsTouched,
    })
    if (choice.kind === 'ask') {
      setAskTemplate(choice.templateId)
      return
    }
    setAskTemplate(null)
    if (choice.kind === 'apply') {
      updateBot(tab, { instructionTemplate: choice.templateId, instructions: choice.text, instructionsTouched: false })
      return
    }
    updateBot(tab, { instructionTemplate: choice.templateId })
  }

  function replaceInstructions() {
    if (!askTemplate) return
    const choice = chooseInstructionTemplate({ nextId: askTemplate, currentText: '', touched: false })
    if (choice.kind !== 'apply') return
    updateBot(tab, { instructionTemplate: choice.templateId, instructions: choice.text, instructionsTouched: false })
    setAskTemplate(null)
  }

  function pickAvatar(id: string) {
    const meta = AVATAR_LIST.find((item) => item.id === id)
    updateBot(tab, { avatarId: id, avatarColor: meta?.defaultColor ?? null })
  }

  function onAvatarKey(event: KeyboardEvent<HTMLDivElement>) {
    const ids = AVATAR_LIST.map((item) => item.id)
    const at = Math.max(0, ids.indexOf(bot.avatarId ?? ids[0] ?? ''))
    let next = at
    if (event.key === 'ArrowRight') next = Math.min(ids.length - 1, at + 1)
    else if (event.key === 'ArrowLeft') next = Math.max(0, at - 1)
    else if (event.key === 'ArrowDown') next = Math.min(ids.length - 1, at + 6)
    else if (event.key === 'ArrowUp') next = Math.max(0, at - 6)
    else return
    event.preventDefault()
    const id = ids[next]
    if (id) pickAvatar(id)
  }

  function hint(text: string) {
    return (
      <Tooltip>
        <TooltipTrigger className="inline-flex text-muted-foreground" aria-label={text}>
          <QuestionMarkCircleIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipContent container={popLayer}>{text}</TooltipContent>
      </Tooltip>
    )
  }

  function done() {
    if (bot.name.trim().length === 0) {
      setNameError(true)
      return
    }
    onClose()
  }

  return (
    <SheetContent
      ref={setHost}
      container={layer}
      data-testid="bot-sheet"
      aria-labelledby="bot-sheet-title"
      onEscapeKeyDown={(event) => {
        if (avatarOpen || templateOpen) {
          event.preventDefault()
          setAvatarOpen(false)
          setTemplateOpen(false)
        }
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        document.getElementById(`bot-name-${tab}`)?.focus()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.shiftKey) return
        const target = event.target
        if (!(target instanceof HTMLElement)) return
        if (target.closest('textarea, summary, button, a, select')) return
        event.preventDefault()
        done()
      }}
    >
      <SheetHeader>
        <span className="grid size-12 place-items-center rounded-xl bg-accent">
          {bot.avatarId ? <BotAvatar id={bot.avatarId} color={bot.avatarColor} state="idle" size={36} /> : null}
        </span>
        <div className="min-w-0 flex-1">
          <SheetTitle id="bot-sheet-title">{bot.name || 'Новый бот'}</SheetTitle>
          <SheetDescription>Имя, внешность и на чём работает</SheetDescription>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Закрыть" onClick={onClose}><XMarkIcon className="size-4" /></Button>
      </SheetHeader>
      <SheetBody>
        <div className="flex items-end gap-4 max-[719px]:flex-col max-[719px]:items-stretch">
          <Popover open={avatarOpen} onOpenChange={setAvatarOpen} modal={false}>
            <PopoverTrigger asChild>
              <button type="button" data-testid={`bot-avatar-open-${tab}`} className="relative grid size-[72px] shrink-0 place-items-center rounded-2xl border border-dashed border-input bg-accent/70" aria-label="Выбрать аватар">
                {bot.avatarId ? <BotAvatar id={bot.avatarId} color={bot.avatarColor} state="idle" size={56} /> : <PlusIcon className="size-4" />}
                <span className="absolute inset-x-0 bottom-1 text-center text-[10.5px] font-bold text-primary">{bot.avatarId ? 'Сменить' : 'Выбрать'}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent container={popLayer} data-testid={`bot-avatar-pop-${tab}`} className="wz-pop z-[60] flex w-[560px] max-w-[calc(100vw-24px)] overflow-hidden p-0" onOpenAutoFocus={(event) => event.preventDefault()}>
              <div className="flex w-[156px] shrink-0 flex-col items-center gap-1 border-r border-border bg-accent/50 px-3 py-4">
                <div className="mb-2 grid size-28 place-items-center rounded-[20px] bg-popover shadow-[inset_0_0_0_1px_var(--border)]">
                  {bot.avatarId ? <BotAvatar id={bot.avatarId} color={bot.avatarColor} state="happy" size={96} /> : <span className="text-xs text-muted-foreground">нет</span>}
                </div>
                <b className="text-sm">{bot.avatarId ? avatarName(bot.avatarId) : 'Без аватара'}</b>
                <span className="text-xs text-muted-foreground">{bot.avatarId ? `цвет: ${colorLabel(bot.avatarColor)}` : 'не пишется в конфиг'}</span>
                <Button variant="ghost" size="sm" className="mt-2" data-testid={`bot-avatar-none-${tab}`} onClick={() => { updateBot(tab, { avatarId: null, avatarColor: null }); setAvatarOpen(false) }}>
                  Без аватара
                </Button>
              </div>
              <div className="flex flex-1 flex-col gap-3 p-4">
                <div className="flex items-baseline justify-between"><b className="text-sm">Персонаж</b><span className="text-xs text-muted-foreground">12</span></div>
                <div className="grid grid-cols-6 gap-1.5" role="radiogroup" aria-label="Аватар" onKeyDown={onAvatarKey}>
                  {AVATAR_LIST.map((item) => {
                    const on = bot.avatarId === item.id
                    return (
                      <button key={item.id} type="button" role="radio" aria-checked={on} aria-label={item.name} data-testid={`bot-avatar-id-${item.id}`} className={on ? 'grid size-14 place-items-center rounded-xl border-2 border-primary bg-accent' : 'grid size-14 place-items-center rounded-xl border border-transparent bg-muted'} onClick={() => pickAvatar(item.id)}>
                        <BotAvatar id={item.id} color={on ? bot.avatarColor : item.defaultColor} state="idle" size={44} />
                      </button>
                    )
                  })}
                </div>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Цвет">
                  {(Object.keys(AVATAR_PALETTE) as (keyof typeof AVATAR_PALETTE)[]).map((key) => (
                    <button key={key} type="button" role="radio" aria-checked={bot.avatarColor === key} aria-label={colorLabel(key)} data-testid={`bot-avatar-color-${key}`} className={bot.avatarColor === key ? 'size-[26px] rounded-full shadow-[0_0_0_2px_var(--primary)]' : 'size-[26px] rounded-full shadow-[0_0_0_1px_var(--border)]'} style={{ background: AVATAR_PALETTE[key].mid }} onClick={() => updateBot(tab, { avatarId: bot.avatarId ?? 'grape', avatarColor: key })} />
                  ))}
                  <button type="button" data-testid={`bot-avatar-own-${tab}`} className="grid size-[26px] place-items-center rounded-full border border-dashed border-input bg-muted text-[10px] text-muted-foreground" onClick={() => updateBot(tab, { avatarId: bot.avatarId ?? 'grape', avatarColor: null })}>
                    Свой
                  </button>
                </div>
              </div>
            </PopoverContent>
          </Popover>
          <div className="wz-pair min-w-0 flex-1" data-testid={`bot-pair-name-${tab}`}>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`bot-name-${tab}`}>Имя</Label>
              <Input id={`bot-name-${tab}`} data-testid={`bot-name-${tab}`} value={bot.name} autoComplete="off" aria-invalid={nameError || undefined} onChange={(event) => { setNameError(false); updateBot(tab, { name: event.target.value }) }} />
              {nameError ? <p className="text-xs font-semibold text-destructive">Нужно имя</p> : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`bot-role-${tab}`}>Роль</Label>
              <Input id={`bot-role-${tab}`} data-testid={`bot-role-${tab}`} value={bot.role} autoComplete="off" onChange={(event) => updateBot(tab, { role: event.target.value })} />
            </div>
          </div>
        </div>
        <RadioGroup className="grid-cols-2" label="На чём работает">
          <RadioCard title="Grok Bot" hint="Без ключа. Папку проекта не видит." name={`bot-engine-${tab}`} checked={!bot.api} onChange={() => updateBot(tab, { api: false })} />
          <RadioCard title="Свой API" hint="DeepSeek, Qwen, Grok (xAI) или другой. Нужен ключ." name={`bot-engine-${tab}`} data-testid={`bot-api-${tab}`} checked={bot.api} onChange={() => enableApi(tab)} />
        </RadioGroup>
        {bot.api ? (
          <>
            <div className="wz-pair" data-testid={`bot-pair-model-${tab}`}>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`bot-provider-${tab}`}>Провайдер</Label>
                <Select id={`bot-provider-${tab}`} data-testid={`bot-provider-${tab}`} value={bot.provider} onChange={(event) => enableApi(tab, event.target.value)}>
                  {(['deepseek', 'qwen', 'xai', 'other'] as const).map((id) => (
                    <option key={id} value={id}>{PROVIDER_LABEL[id]} · {keyReady(id) ? 'ключ есть' : 'нет ключа'}</option>
                  ))}
                </Select>
                <p className="text-xs text-muted-foreground">
                  ключ {PROVIDER_LABEL[bot.provider] ?? bot.provider} · общий
                  {' '}
                  <Button variant="link" onClick={() => onAddKey(bot.provider)}>Изменить ключ</Button>
                </p>
                {!keyReady(bot.provider) ? <p className="text-xs font-semibold text-[var(--warn-fg)]">Ключа {PROVIDER_LABEL[bot.provider] ?? bot.provider} нет — бот не ответит</p> : null}
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor={`bot-model-${tab}`}>Модель</Label>
                  {hint(modelHint(bot, catalog, keyReady(bot.provider)))}
                </div>
                <Select id={`bot-model-${tab}`} className="wz-mono" data-testid={`bot-model-${tab}`} value={modelSelectValue(fieldsOf(bot), catalogProvider(bot.provider, catalog).ids)} onChange={(event) => {
                  const value = event.target.value
                  writeBot(tab, (current) => withFields(current, value === CUSTOM_MODEL ? selectCustomModel(fieldsOf(current)) : selectListedModel(fieldsOf(current), value)))
                }}>
                  <optgroup label={bot.provider}>
                    {catalogProvider(bot.provider, catalog).ids.map((model) => <option key={model} value={model}>{model}</option>)}
                  </optgroup>
                  <option value={CUSTOM_MODEL}>своя</option>
                </Select>
                <p className="text-xs text-muted-foreground">{modelHint(bot, catalog, keyReady(bot.provider))}</p>
              </div>
            </div>
            {showCustomModel(fieldsOf(bot)) ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`bot-model-custom-${tab}`}>Своя модель</Label>
                <Input id={`bot-model-custom-${tab}`} className="wz-mono" data-testid={`bot-model-custom-${tab}`} value={bot.model} autoComplete="off" onChange={(event) => {
                  const model = event.target.value
                  writeBot(tab, (current) => withFields(current, editCustomModel(fieldsOf(current), model)))
                }} />
              </div>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`bot-template-${tab}`}>Шаблон инструкций</Label>
              <Popover open={templateOpen} onOpenChange={setTemplateOpen} modal={false}>
                <PopoverTrigger asChild>
                  <button type="button" id={`bot-template-${tab}`} data-testid={`bot-template-${tab}`} className="wz-select flex h-9 w-full items-center rounded-md border border-input bg-card px-3 text-left text-sm font-normal text-foreground shadow-[var(--wz-shadow)]" aria-haspopup="listbox" aria-expanded={templateOpen}>
                    {instructionTemplateById(bot.instructionTemplate)?.title ?? 'Своя'}
                  </button>
                </PopoverTrigger>
                <PopoverContent container={popLayer} side="bottom" avoidCollisions={false} data-testid={`bot-template-list-${tab}`} className="z-[60] w-[var(--radix-popover-trigger-width)] p-1" onOpenAutoFocus={(event) => event.preventDefault()}>
                  <div role="listbox" aria-label="Шаблон инструкций" className="flex flex-col">
                    {INSTRUCTION_TEMPLATES.map((item) => {
                      const on = bot.instructionTemplate === item.id
                      return (
                        <button key={item.id} type="button" role="option" aria-selected={on} data-testid={`bot-template-option-${item.id}`} className={on ? 'w-full cursor-pointer rounded-md border-0 bg-accent px-2.5 py-1.5 text-left text-sm font-semibold' : 'w-full cursor-pointer rounded-md border-0 bg-transparent px-2.5 py-1.5 text-left text-sm hover:bg-accent'} onClick={() => pickTemplate(item.id)}>
                          {item.title}
                        </button>
                      )
                    })}
                  </div>
                </PopoverContent>
              </Popover>
              {askTemplate ? (
                <div role="alertdialog" aria-labelledby={`bot-template-ask-${tab}`} data-testid={`bot-template-confirm-${tab}`} className="rounded-lg border border-border bg-accent/60 px-3 py-2.5">
                  <p id={`bot-template-ask-${tab}`} className="text-[13px]">В поле уже ваш текст. Заменить его шаблоном «{askingTitle}»?</p>
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" data-testid={`bot-template-replace-${tab}`} onClick={replaceInstructions}>Заменить</Button>
                    <Button size="sm" variant="outline" data-testid={`bot-template-keep-${tab}`} onClick={() => setAskTemplate(null)}>Оставить</Button>
                  </div>
                </div>
              ) : null}
              <Label htmlFor={`bot-instructions-${tab}`}>Инструкции</Label>
              <Textarea id={`bot-instructions-${tab}`} data-testid={`bot-instructions-${tab}`} value={bot.instructions} onChange={(event) => updateBot(tab, { instructions: event.target.value, instructionsTouched: true })} />
            </div>
            <ContextPick
              bot={bot}
              testId={`bot-context-${tab}`}
              slider
              onChange={(contextLimit) => writeBot(tab, (current) => alignLimits({ ...current, contextLimit, contextTouched: true }))}
            />
            <CapabilityToggles
              bot={bot}
              tab={tab}
              onToggle={(key, on) => writeBot(tab, (current) => alignLimits({
                ...current,
                capabilitiesTouched: true,
                capabilities: { ...current.capabilities, [key]: on },
              }))}
            />
          </>
        ) : <p className="text-[13px] text-muted-foreground">У бота Grok доступа к папке нет. Ключ ему не нужен.</p>}
        <Accordion data-testid={`bot-extra-${tab}`} open={bot.extraOpen} onToggle={(event) => {
          const open = event.currentTarget.open
          writeBot(tab, (current) => (current.extraOpen === open ? current : { ...current, extraOpen: open }))
        }}>
          <AccordionTrigger data-testid={`bot-extra-summary-${tab}`}>
            <span className="flex flex-wrap items-baseline gap-2.5"><b>Дополнительно</b><small className="text-xs font-normal text-muted-foreground">id, имя ключа и base_url</small></span>
          </AccordionTrigger>
          <AccordionContent>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`bot-id-${tab}`}>Id <Badge variant="soft">авто</Badge></Label>
              <Input id={`bot-id-${tab}`} className="wz-mono" data-testid={`bot-id-${tab}`} value={bot.id} autoComplete="off" onChange={(event) => updateBot(tab, { id: event.target.value }, true)} onBlur={() => { if (bot.idTouched) commitBotId(tab) }} />
              {showIdMessage ? <p className="text-xs font-semibold text-destructive" data-testid={`bot-id-error-${tab}`} role="alert">{idMessage}</p> : null}
              <p className="text-xs text-muted-foreground">Короткое имя латиницей, в конце -bot. Пока не поправите, собирается из имени.</p>
            </div>
            {bot.api ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`bot-key-${tab}`}>Имя переменной ключа <Badge variant="soft">авто</Badge></Label>
                  <Input id={`bot-key-${tab}`} className="wz-mono" data-testid={`bot-key-${tab}`} value={keyName} readOnly aria-label={`Использует общий ключ ${PROVIDER_LABEL[bot.provider] ?? bot.provider}`} />
                  <p className="text-xs text-muted-foreground">Один ключ на провайдера. Его меняют на шаге «Ключи», не у бота.</p>
                </div>
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor={`bot-base-${tab}`}>base_url</Label>
                    {!bot.baseUrlTouched && bot.baseUrl ? <Badge variant="soft">авто</Badge> : null}
                  </div>
                  <Input id={`bot-base-${tab}`} className="wz-mono" data-testid={`bot-base-${tab}`} value={bot.baseUrl} autoComplete="off" onChange={(event) => {
                    const baseUrl = event.target.value
                    writeBot(tab, (current) => withFields(current, editBaseUrl(fieldsOf(current), baseUrl)))
                  }} />
                  <p className="text-xs text-muted-foreground">Адрес API. Для DeepSeek, Qwen и xAI уже подставлен, можно заменить.</p>
                </div>
                {bot.baseUrlTouched ? (
                  <Button variant="link" onClick={() => writeBot(tab, (current) => withFields(current, applyProvider({ ...fieldsOf(current), baseUrlTouched: false }, current.provider)))}>
                    Вернуть подстановку
                  </Button>
                ) : null}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`bot-tools-${tab}`}>Доступ к папке проекта</Label>
                  <Select id={`bot-tools-${tab}`} data-testid={`bot-tools-${tab}`} value={bot.projectTools} onChange={(event) => updateBot(tab, { projectTools: event.target.value === 'read' || event.target.value === 'propose' ? event.target.value : 'off' })}>
                    <option value="off">выключен</option>
                    <option value="read">только чтение</option>
                    <option value="propose">чтение и предложения</option>
                  </Select>
                </div>
              </>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`bot-avatar-${tab}`}>Своя картинка, путь</Label>
              <Input id={`bot-avatar-${tab}`} className="wz-mono" data-testid={`bot-avatar-${tab}`} value={bot.avatar} autoComplete="off" placeholder="assets/bot.svg" onChange={(event) => updateBot(tab, { avatar: event.target.value })} />
            </div>
          </AccordionContent>
        </Accordion>
      </SheetBody>
      <SheetFooter>
        <Button variant="outline" onClick={onClose}>Отмена</Button>
        <Button data-testid="bot-sheet-done" onClick={done}>{bot.name.trim().length === 0 && form.bots.length > 1 ? 'Добавить в команду' : 'Готово'}</Button>
      </SheetFooter>
    </SheetContent>
  )
}

function modelHint(bot: BotForm, catalog: Partial<Record<string, ModelCatalog>>, ready: boolean): string {
  const label = PROVIDER_LABEL[bot.provider] ?? bot.provider
  const models = catalogProvider(bot.provider, catalog)
  if (!ready) {
    return 'Пункт «своя» открывает ручной ввод.'
  }
  if (models.live) {
    return `Ключ ${label} проверен — модели из живого списка провайдера.`
  }
  if (models.ids.length === 0) {
    return 'Список не обновлён · укажите модель вручную.'
  }
  return `Ключ ${label} проверен, список не обновлён — запасной список (пример, 0.3.4).`
}

function ContextPick({
  bot,
  testId,
  onChange,
  slider = false,
}: {
  bot: BotForm
  testId: string
  onChange: (value: number) => void
  slider?: boolean
}) {
  const max = contextCeiling(bot.provider, bot.model, showCustomModel(fieldsOf(bot)))
  const options = contextOptions(max)
  const value = options.includes(bot.contextLimit) ? bot.contextLimit : (options[0] ?? bot.contextLimit)
  const index = Math.max(0, options.indexOf(value))
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={testId}>Лимит контекста</Label>
      {slider ? (
        <input
          id={`${testId}-slider`}
          type="range"
          min={0}
          max={Math.max(0, options.length - 1)}
          step={1}
          value={index}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, options.length - 1)}
          aria-valuenow={index}
          aria-valuetext={formatContext(value)}
          data-testid={`${testId}-slider`}
          onChange={(event) => {
            const next = options[Number(event.target.value)]
            if (next !== undefined) {
              onChange(next)
            }
          }}
        />
      ) : null}
      <Select id={testId} data-testid={testId} value={String(value)} onChange={(event) => onChange(Number(event.target.value))}>
        {options.map((option) => <option key={option} value={option}>{formatContext(option)}</option>)}
      </Select>
      <p className="text-xs text-muted-foreground">Старые сообщения сверх {formatContext(value)} не уйдут в запрос. Системный текст и последний ход остаются.</p>
    </div>
  )
}

function CapabilityToggles({
  bot,
  tab,
  onToggle,
}: {
  bot: BotForm
  tab: number
  onToggle: (key: 'image_input' | 'video_input', on: boolean) => void
}) {
  const ceiling = capabilityCeiling(bot.provider, bot.model, showCustomModel(fieldsOf(bot)))
  return (
    <div className="flex flex-col gap-2" data-testid={`bot-caps-${tab}`}>
      <p className="text-xs text-muted-foreground">Текст включён всегда. Вложения в этой версии не отправляются — только флаги.</p>
      {ceiling.image_input ? (
        <Switch
          flat
          data-testid={`bot-cap-image-${tab}`}
          checked={bot.capabilities.image_input}
          label="Изображения"
          hint="Модель может принять картинку, когда вложения появятся."
          onChange={(event) => onToggle('image_input', event.target.checked)}
        />
      ) : null}
      {ceiling.video_input ? (
        <Switch
          flat
          data-testid={`bot-cap-video-${tab}`}
          checked={bot.capabilities.video_input}
          label="Видео"
          hint="Модель может принять видео, когда вложения появятся."
          onChange={(event) => onToggle('video_input', event.target.checked)}
        />
      ) : null}
    </div>
  )
}
