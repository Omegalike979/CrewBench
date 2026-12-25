import { useEffect, useState } from 'react'
import type { CommandResult, ModelProfile, NewProfileInput, PermissionMode } from '@shared/types'
import { makeHandle } from '@shared/mentions'
import { PARTNER } from '@shared/partner'
import { tr } from '@shared/i18n'
import { useStore } from '../store'
import { api, askConfirm, COLORS, groupByProvider, isDarkColor, PLATFORM } from '../util'
import { Avatar, ColorDot, Icon, Modal, NumberField, ProviderHeader } from './common'
import { SettingsView } from './SettingsView'

type Preset = { label: string; values: Partial<NewProfileInput> }

const PARTNER_PRESET: Preset = {
  label: PARTNER.name,
  values: {
    provider: 'openai',
    baseUrl: PARTNER.openaiBaseUrl,
    model: '',
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    thinking: 'adaptive',
    effort: 'default',
    promptCaching: true,
    officialExtras: false
  }
}

const PRESETS: Preset[] = [
  {
    label: 'Claude Opus 5.6',
    values: {
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-opus-5-6',
      name: 'Opus 5.6',
      contextWindow: 1_000_000,
      maxOutputTokens: 64_000,
      thinking: 'adaptive',
      effort: 'high',
      promptCaching: true,
      officialExtras: true,
      priceInput: 4,
      priceOutput: 20
    }
  },
  {
    label: 'Claude Sonnet 5.6',
    values: {
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-5-6',
      name: 'Sonnet 5.6',
      contextWindow: 1_000_000,
      maxOutputTokens: 64_000,
      thinking: 'adaptive',
      effort: 'high',
      promptCaching: true,
      officialExtras: false,
      priceInput: 2,
      priceOutput: 10
    }
  },
  {
    label: 'Claude Haiku 5.5',
    values: {
      // Prices for prompts up to 100k tokens; longer ones cost more.
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-haiku-5-5',
      name: 'Haiku 5.5',
      contextWindow: 1_000_000,
      maxOutputTokens: 64_000,
      thinking: 'adaptive',
      effort: 'default',
      promptCaching: true,
      officialExtras: false,
      priceInput: 0.1,
      priceOutput: 0.5
    }
  },
  {
    label: 'OpenAI',
    values: { provider: 'openai', openaiApi: 'responses', baseUrl: 'https://api.openai.com/v1', model: '', contextWindow: 400_000, maxOutputTokens: 32_000, effort: 'default', officialExtras: false }
  },
  {
    label: 'Kimi (Moonshot)',
    values: { provider: 'openai', baseUrl: 'https://api.moonshot.ai/v1', model: '', name: 'Kimi', contextWindow: 256_000, maxOutputTokens: 32_000, effort: 'default', officialExtras: false }
  },
  {
    label: 'OpenRouter',
    values: { provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: '', contextWindow: 200_000, maxOutputTokens: 32_000, effort: 'default', officialExtras: false }
  },
  {
    label: 'DeepSeek',
    values: { provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', name: 'DeepSeek', contextWindow: 128_000, maxOutputTokens: 8_000, effort: 'default', officialExtras: false }
  },
  {
    get label() { return tr('Local (Ollama / LM Studio)', 'Локальная (Ollama / LM Studio)') },
    values: { provider: 'openai', baseUrl: 'http://localhost:11434/v1', model: '', contextWindow: 32_000, maxOutputTokens: 8_000, effort: 'default', officialExtras: false }
  },
  {
    get label() { return tr('Anthropic-compatible API', 'Anthropic-совместимый API') },
    values: { provider: 'anthropic', baseUrl: '', model: '', contextWindow: 200_000, maxOutputTokens: 32_000, thinking: 'off', effort: 'default', promptCaching: false, officialExtras: false }
  },
  {
    label: 'AgentRouter',
    values: {
      ...agentRouterPatch('anthropic'),
      model: '',
      contextWindow: 200_000,
      maxOutputTokens: 32_000,
      thinking: 'off',
      effort: 'default',
      promptCaching: false,
      officialExtras: false,
      impersonate: 'claude-code'
    }
  }
]

/** AgentRouter serves both protocols from one host; only the base path and auth header differ. */
function agentRouterPatch(provider: NewProfileInput['provider']): Partial<NewProfileInput> {
  return provider === 'anthropic'
    ? { provider, baseUrl: 'https://agentrouter.org', authHeader: 'bearer' }
    : { provider, baseUrl: 'https://agentrouter.org/v1' }
}

/** Like AgentRouter: one host, two protocols. */
function partnerPatch(provider: NewProfileInput['provider']): Partial<NewProfileInput> {
  return { provider, baseUrl: provider === 'anthropic' ? PARTNER.anthropicBaseUrl : PARTNER.openaiBaseUrl }
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return ''
  }
}

function blankProfile(color: string): NewProfileInput {
  return {
    name: '',
    provider: 'openai',
    baseUrl: '',
    model: '',
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    color,
    thinking: 'adaptive',
    effort: 'default',
    promptCaching: true,
    officialExtras: false
  }
}

export function ProfileModal({ profile, preset }: { profile?: ModelProfile; preset?: 'partner' }) {
  const set = useStore((s) => s.set)
  const profiles = useStore((s) => s.profiles)
  const [form, setForm] = useState<NewProfileInput>(() => (profile ? { ...profile } : { ...blankProfile(COLORS[profiles.length % COLORS.length]), ...(preset === 'partner' ? PARTNER_PRESET.values : {}) }))
  const [apiKey, setApiKey] = useState('')
  const [hasKey, setHasKey] = useState(profile?.hasKey ?? false)
  const [headersText, setHeadersText] = useState(() =>
    Object.entries(profile?.extraHeaders ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n')
  )
  const [busy, setBusy] = useState(false)
  const [test, setTest] = useState<CommandResult | null>(null)
  const [error, setError] = useState('')
  const projectOpen = useStore((s) => s.meta !== null)
  // A new connection made while a project is open is usually meant for the team - go back there.
  const close = (): void => set('modal', projectOpen && !profile ? { kind: 'addmember' } : null)
  const upd = (patch: Partial<NewProfileInput>): void => setForm((f) => ({ ...f, ...patch }))
  const isAnthropic = form.provider === 'anthropic'
  const agentRouter = /(^|\.)agentrouter\.org$/.test(hostOf(form.baseUrl))
  const partner = hostOf(form.baseUrl) === hostOf(PARTNER.url)
  const setProvider = (provider: NewProfileInput['provider']): void => upd(agentRouter ? agentRouterPatch(provider) : partner ? partnerPatch(provider) : { provider })
  const applyPreset = (p: Preset): void => {
    setTest(null)
    setError('')
    upd({ authHeader: undefined, impersonate: undefined, openaiApi: undefined, priceInput: undefined, priceOutput: undefined, ...p.values, name: p.values.name ?? form.name })
  }

  const save = async (andTest = false): Promise<ModelProfile | null> => {
    setError('')
    if (!form.name.trim() || !form.model.trim() || !form.baseUrl.trim()) {
      setError(tr('Fill in the name, base URL and model ID', 'Заполните имя, base URL и имя модели'))
      return null
    }
    const local = /localhost|127\.0\.0\.1/.test(form.baseUrl)
    if (!apiKey.trim() && !hasKey && !local) {
      setError(tr('Enter an API key', 'Введите API-ключ'))
      return null
    }
    const extraHeaders: Record<string, string> = {}
    for (const line of headersText.split('\n')) {
      const idx = line.indexOf(':')
      if (idx > 0) extraHeaders[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
    }
    setBusy(true)
    try {
      const saved = await api.saveProfile({ ...form, extraHeaders: Object.keys(extraHeaders).length ? extraHeaders : undefined, id: profile?.id ?? form.id }, apiKey.trim() || undefined)
      setForm({ ...saved })
      setHasKey(saved.hasKey)
      setApiKey('')
      if (andTest) {
        setTest({ ok: true, get text() { return tr('Testing…', 'Проверяю…') } })
        setTest(await api.testProfile(saved.id))
      }
      return saved
    } catch (e) {
      setError((e as Error).message)
      return null
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={profile ? tr(`Connection: ${profile.name}`, `Подключение: ${profile.name}`) : tr('New model connection', 'Новое подключение модели')}
      onClose={close}
      width={680}
      footer={
        <>
          {profile && (
            <button
              className="btn danger"
              onClick={async () => {
                if (!(await askConfirm({ title: tr(`Delete connection “${profile.name}”?`, `Удалить подключение «${profile.name}»?`), get text() { return tr('The key will be erased. Team models that use this connection will stop responding.', 'Ключ будет стёрт. Модели команд, которые используют это подключение, перестанут отвечать.') }, get action() { return tr('Delete', 'Удалить') } }))) return
                await api.deleteProfile(profile.id)
                close()
              }}
            >
              {tr('Delete', 'Удалить')}
            </button>
          )}
          <span className="grow form-error" role="alert">
            {error}
          </span>
          <button className="btn secondary" disabled={busy} onClick={() => void save(true)}>
            <Icon name="debug-alt" className="small" /> {tr('Save and test', 'Сохранить и проверить')}
          </button>
          <button
            className="btn"
            disabled={busy}
            onClick={async () => {
              if (await save()) close()
            }}
          >
            {tr('Save', 'Сохранить')}
          </button>
        </>
      }
    >
      {!profile && (
        <div className="presets">
          <button className={`chip-btn${partner ? ' on' : ''}`} onClick={() => applyPreset(PARTNER_PRESET)}>
            {PARTNER_PRESET.label} <span className="ad-tag">{tr('Ad', 'Реклама')}</span>
          </button>
          {PRESETS.map((p) => (
            <button key={p.label} className={`chip-btn${p.values.baseUrl === form.baseUrl && (p.values.model || '') === form.model && form.baseUrl ? ' on' : ''}`} onClick={() => applyPreset(p)}>
              {p.label}
            </button>
          ))}
        </div>
      )}
      {partner && (
        <div className="partner-hint">
          {tr('Create a key in your account at', 'Ключ создаётся в кабинете')}{' '}
          <a href={PARTNER.url} target="_blank" rel="noreferrer">
            {PARTNER.name}
          </a>
          {tr(', and copy the model ID from the', ', а имя модели берётся из')}{' '}
          <a href={PARTNER.modelsUrl} target="_blank" rel="noreferrer">
            {tr('catalog', 'каталога')}
          </a>
          .
        </div>
      )}
      {agentRouter && (
        <div className="card" style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <b style={{ marginRight: 6 }}>AgentRouter</b>
            <button className={`btn small${isAnthropic ? '' : ' secondary'}`} onClick={() => setProvider('anthropic')}>
              Anthropic (/v1/messages)
            </button>
            <button className={`btn small${isAnthropic ? ' secondary' : ''}`} onClick={() => setProvider('openai')}>
              OpenAI-compatible
            </button>
          </div>
          <span className="hint">
            {tr('AgentRouter accepts only known agent clients, so requests are sent as if from Claude Code (checkbox below).', 'AgentRouter принимает только известные агентные клиенты, поэтому запросы отправляются как от Claude Code (галочка ниже).')}
          </span>
        </div>
      )}
      <div className="form-grid">
        <div className="field">
          <label>{tr('Name on the team', 'Имя в команде')}</label>
          <input value={form.name} placeholder="Opus 5.6" onChange={(e) => upd({ name: e.target.value })} autoFocus />
          <span className="hint">{tr('Tag: @', 'Тег: @')}{makeHandle(form.name || tr('Name', 'Имя'))}</span>
        </div>
        <div className="field">
          <label>{tr('API protocol', 'Протокол API')}</label>
          <select value={form.provider} onChange={(e) => setProvider(e.target.value as NewProfileInput['provider'])}>
            <option value="openai">OpenAI-compatible</option>
            <option value="anthropic">Anthropic (/v1/messages)</option>
          </select>
        </div>
        {!isAnthropic && (
          <div className="field full">
            <label>{tr('OpenAI API endpoint', 'Эндпоинт OpenAI API')}</label>
            <select value={form.openaiApi ?? 'chat'} onChange={(e) => upd({ openaiApi: e.target.value === 'chat' ? undefined : 'responses' })}>
              <option value="chat">{tr('/v1/chat/completions — works with almost every compatible server', '/v1/chat/completions — поддерживают почти все совместимые серверы')}</option>
              <option value="responses">{tr('/v1/responses — OpenAI\'s newer API', '/v1/responses — новый API OpenAI')}</option>
            </select>
            <span className="hint">
              {tr(
                'Some models need /v1/responses because they do not allow tools together with reasoning_effort on /chat/completions (for example, gpt-6-astra). It also streams reasoning summaries.',
                '/v1/responses нужен моделям, которые на /chat/completions не дают вызывать инструменты вместе с reasoning_effort (например, gpt-6-astra); там же стримятся сводки рассуждений.'
              )}
            </span>
          </div>
        )}
        <div className="field full">
          <label>Base URL</label>
          <input value={form.baseUrl} placeholder={isAnthropic ? 'https://api.anthropic.com' : 'https://api.example.com/v1'} onChange={(e) => upd({ baseUrl: e.target.value })} />
        </div>
        <div className="field">
          <label>{tr('Model ID', 'Имя модели (model id)')}</label>
          <input value={form.model} placeholder={isAnthropic ? 'claude-opus-5-6' : 'kimi-k3'} onChange={(e) => upd({ model: e.target.value })} className="mono" />
        </div>
        <div className="field">
          <label>
            {tr('API key ', 'API-ключ ')}{hasKey && <span style={{ color: 'var(--ok)' }}>{tr('✓ saved', '✓ сохранён')}</span>}
          </label>
          <input
            type="password"
            value={apiKey}
            placeholder={hasKey ? tr('•••••••• (leave empty to keep it)', '•••••••• (оставьте пустым, чтобы не менять)') : 'sk-…'}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
          />
          <span className="hint">{tr('Stored on this computer, encrypted by the operating system.', 'Хранится на этом компьютере, шифруется средствами ОС.')}</span>
        </div>
        <div className="field">
          <label>{tr('Context window, tokens', 'Окно контекста, токенов')}</label>
          <NumberField min={4000} value={form.contextWindow} onCommit={(contextWindow) => upd({ contextWindow })} />
          <span className="hint">{tr('Set it below the real window to compact earlier and save money.', 'Можно указать меньше реального окна, чтобы сжимать раньше и экономить.')}</span>
        </div>
        <div className="field">
          <label>{tr('Max output tokens', 'Макс. токенов ответа')}</label>
          <NumberField min={1000} value={form.maxOutputTokens} onCommit={(maxOutputTokens) => upd({ maxOutputTokens })} />
          <span className="hint">{tr('Includes reasoning. For agent work, use 32k or more.', 'Включая размышления. Для агентной работы — от 32k.')}</span>
        </div>
        <div className="field">
          <label>{isAnthropic ? tr('Effort (reasoning depth)', 'Effort (глубина размышлений)') : 'reasoning_effort'}</label>
          <select value={form.effort} onChange={(e) => upd({ effort: e.target.value as NewProfileInput['effort'] })}>
            <option value="default">{tr('default (not sent)', 'по умолчанию (не передавать)')}</option>
            {!isAnthropic && <option value="none">{tr('none (no reasoning; some models need this to use tools)', 'none (без рассуждений — нужно некоторым моделям для инструментов)')}</option>}
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
            <option value="xhigh">xhigh</option>
            <option value="max">max</option>
          </select>
        </div>
        {isAnthropic && (
          <div className="field">
            <label>{tr('Thinking', 'Размышления (thinking)')}</label>
            <select value={form.thinking} onChange={(e) => upd({ thinking: e.target.value as NewProfileInput['thinking'] })}>
              <option value="adaptive">{tr('adaptive (recommended for Claude)', 'adaptive (рекомендуется для Claude)')}</option>
              <option value="off">{tr('do not send the parameter', 'не передавать параметр')}</option>
            </select>
          </div>
        )}
        {isAnthropic && (
          <div className="field full">
            <label>{tr('How to send the key', 'Как передавать ключ')}</label>
            <select value={form.authHeader ?? 'auto'} onChange={(e) => upd({ authHeader: e.target.value === 'auto' ? undefined : (e.target.value as NewProfileInput['authHeader']) })}>
              <option value="auto">{tr('auto (x-api-key for api.anthropic.com, otherwise both headers)', 'авто (x-api-key для api.anthropic.com, иначе оба заголовка)')}</option>
              <option value="x-api-key">{tr('x-api-key (official Anthropic API)', 'x-api-key (официальный API Anthropic)')}</option>
              <option value="bearer">{tr('Authorization: Bearer (like ANTHROPIC_AUTH_TOKEN; AgentRouter and other proxies)', 'Authorization: Bearer (как ANTHROPIC_AUTH_TOKEN — AgentRouter и др. прокси)')}</option>
              <option value="both">{tr('both headers', 'оба заголовка')}</option>
            </select>
          </div>
        )}
        {isAnthropic && (
          <div className="field full" style={{ gap: 6 }}>
            <label className="check">
              <input type="checkbox" checked={form.promptCaching} onChange={(e) => upd({ promptCaching: e.target.checked })} />
              <span>{tr('Prompt caching: makes long agent work much cheaper', 'Кэширование промптов — сильно удешевляет долгую работу агента')}</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={form.officialExtras} onChange={(e) => upd({ officialExtras: e.target.checked })} />
              <span>
                {tr(
                  'Official API extras (api.anthropic.com only): a fallback model when a classifier refuses, streamed tool arguments, lenient handling of thinking blocks. Other Anthropic-compatible services may reject them.',
                  'Расширения официального API (только api.anthropic.com): резервная модель при отказе классификатора, потоковая передача аргументов инструментов, мягкая обработка thinking-блоков. Сторонние Anthropic-совместимые сервисы могут их не принимать.'
                )}
              </span>
            </label>
          </div>
        )}
        <div className="field">
          <label>{tr('Input price, $ / 1M (optional)', 'Цена входа, $ / 1M (необязательно)')}</label>
          <input type="number" step="0.01" value={form.priceInput ?? ''} onChange={(e) => upd({ priceInput: e.target.value === '' ? undefined : Number(e.target.value) })} />
        </div>
        <div className="field">
          <label>{tr('Output price, $ / 1M (optional)', 'Цена выхода, $ / 1M (необязательно)')}</label>
          <input type="number" step="0.01" value={form.priceOutput ?? ''} onChange={(e) => upd({ priceOutput: e.target.value === '' ? undefined : Number(e.target.value) })} />
        </div>
        <div className="field full">
          <label className="check">
            <input
              type="checkbox"
              checked={form.impersonate === 'claude-code'}
              onChange={(e) => upd({ impersonate: e.target.checked ? 'claude-code' : undefined })}
            />
            <span>{tr('Identify as Claude Code (User-Agent, x-app, beta flags, system prompt line), for proxies like AgentRouter', 'Представляться как Claude Code (User-Agent, x-app, beta-флаги, строка system prompt) — для прокси вроде AgentRouter')}</span>
          </label>
        </div>
        <div className="field full">
          <label>{tr('Extra HTTP headers (optional, one “Name: value” per line)', 'Дополнительные HTTP-заголовки (необязательно, по одному «Имя: значение» в строке)')}</label>
          <textarea rows={2} className="mono" value={headersText} onChange={(e) => setHeadersText(e.target.value)} placeholder="User-Agent: my-client/1.0" />
        </div>
        <div className="field full">
          <label>{tr('Color', 'Цвет')}</label>
          <div className="color-row">
            {COLORS.map((c) => (
              <button type="button" key={c} aria-label={tr(`Color ${c}`, `Цвет ${c}`)} aria-pressed={form.color === c} className={`swatch${form.color === c ? ' on' : ''}`} style={{ background: c, boxShadow: isDarkColor(c) ? 'inset 0 0 0 1px rgba(255,255,255,0.35)' : undefined }} title={isDarkColor(c) ? tr('black', 'чёрный') : undefined} onClick={() => upd({ color: c })} />
            ))}
          </div>
        </div>
      </div>
      {test && <div className={`test-result ${test.ok ? 'ok' : 'bad'}`}>{test.text}</div>}
    </Modal>
  )
}

export function AddMemberModal() {
  const set = useStore((s) => s.set)
  const profiles = useStore((s) => s.profiles)
  const members = useStore((s) => s.members)
  const [perm, setPerm] = useState<PermissionMode>('auto')
  const [busy, setBusy] = useState<string | null>(null)
  const close = (): void => set('modal', null)

  return (
    <Modal
      title={tr('Add a model to the team', 'Добавить модель в команду')}
      onClose={close}
      footer={
        <>
          <span className="grow">{tr('Default permissions for a new model:', 'Права по умолчанию для новой модели:')}</span>
          <div className="seg">
            {(['read-only', 'auto', 'full'] as PermissionMode[]).map((m) => (
              <button key={m} className={perm === m ? 'on' : ''} onClick={() => setPerm(m)}>
                {m === 'read-only' ? 'Read-only' : m === 'auto' ? 'Auto' : 'Full'}
              </button>
            ))}
          </div>
        </>
      }
    >
      {profiles.length === 0 && <p className="muted">{tr('The library has no connections yet. Create the first one: a base URL, an API key and a model ID.', 'В библиотеке пока нет подключений. Создайте первое — это base URL, ключ и имя модели.')}</p>}
      {groupByProvider(profiles).map((g) => (
        <div key={g.label} className="provider-group">
          <ProviderHeader label={g.label} count={g.items.length} />
          {g.items.map((p) => {
        const count = members.filter((m) => m.profileId === p.id).length
        return (
          <div key={p.id} className="proj-row" style={{ margin: 0 }}>
            <ColorDot color={p.color} size={12} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ color: 'var(--fg-strong)', fontWeight: 600 }}>
                {p.name} {count > 0 && <span className="faint" style={{ fontWeight: 400 }}>{tr('· already on the team', '· уже в команде')}{count > 1 ? ` ×${count}` : ''}</span>}
              </div>
              <div className="p mono">
                {p.model} · {p.provider === 'anthropic' ? 'Anthropic API' : p.openaiApi === 'responses' ? 'OpenAI Responses' : 'OpenAI-compatible'}
              </div>
              {!p.hasKey && <div style={{ color: 'var(--warn)', fontSize: 11.5 }}>{tr('no API key', 'ключ не задан')}</div>}
            </div>
            <button className="btn secondary small" onClick={() => set('modal', { kind: 'profile', profile: p })}>
              <Icon name="settings-gear" className="small" />
            </button>
            <button
              className="btn small"
              disabled={busy !== null}
              onClick={async () => {
                setBusy(p.id)
                try {
                  await api.addMember(p.id, { permission: perm })
                  close()
                } catch (e) {
                  useStore.getState().toast('error', (e as Error).message)
                } finally {
                  setBusy(null)
                }
              }}
            >
              {busy === p.id ? <Icon name="loading" className="small spin" /> : <Icon name="add" className="small" />} {tr('Add to team', 'В команду')}
            </button>
          </div>
        )
          })}
        </div>
      ))}
      <div style={{ marginTop: 12 }}>
        <button className="btn secondary" onClick={() => set('modal', { kind: 'profile' })}>
          <Icon name="plug" className="small" /> {tr('New connection…', 'Новое подключение…')}
        </button>
      </div>
    </Modal>
  )
}

export function NewChatModal() {
  const set = useStore((s) => s.set)
  const members = useStore((s) => s.members)
  const openTab = useStore((s) => s.openTab)
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const close = (): void => set('modal', null)
  const create = async (): Promise<void> => {
    if (!name.trim()) return
    try {
      const id = await api.createChat(name, picked)
      close()
      openTab({ kind: 'chat', id })
    } catch (e) {
      useStore.getState().toast('error', (e as Error).message)
    }
  }
  return (
    <Modal
      title={tr('New group chat', 'Новый групповой чат')}
      onClose={close}
      width={480}
      footer={
        <>
          <button className="btn secondary" onClick={close}>
            {tr('Cancel', 'Отмена')}
          </button>
          <button className="btn" disabled={!name.trim()} onClick={() => void create()}>
            {tr('Create', 'Создать')}
          </button>
        </>
      }
    >
      <div className="field" style={{ marginBottom: 12 }}>
        <label>{tr('Name', 'Название')}</label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="security" autoFocus onKeyDown={(e) => e.key === 'Enter' && void create()} />
      </div>
      <div className="field">
        <label>{tr('Members', 'Участники')}</label>
        {members.map((m) => (
          <label key={m.agentId} className="check" style={{ alignItems: 'center', padding: '3px 0' }}>
            <input type="checkbox" checked={picked.includes(m.agentId)} onChange={(e) => setPicked(e.target.checked ? [...picked, m.agentId] : picked.filter((x) => x !== m.agentId))} />
            <Avatar member={m} size={18} /> {m.name}
          </label>
        ))}
      </div>
    </Modal>
  )
}

export function NewProjectModal() {
  const set = useStore((s) => s.set)
  const [name, setName] = useState('')
  const [folder, setFolder] = useState('')
  const [error, setError] = useState('')
  const close = (): void => set('modal', null)

  useEffect(() => {
    if (!name && folder) setName(folder.split(/[\\/]/).filter(Boolean).pop() ?? '')
  }, [folder]) // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (): Promise<void> => {
    setError('')
    try {
      const meta = await api.createProject(name || 'Project', folder)
      set('projects', await api.listProjects())
      close()
      await api.openProject(meta.id)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <Modal
      title={tr('New project', 'Новый проект')}
      onClose={close}
      width={560}
      footer={
        <>
          <span className="grow form-error" role="alert">
            {error}
          </span>
          <button className="btn secondary" onClick={close}>
            {tr('Cancel', 'Отмена')}
          </button>
          <button className="btn" disabled={!folder} onClick={() => void create()}>
            {tr('Create', 'Создать')}
          </button>
        </>
      }
    >
      <div className="field" style={{ marginBottom: 12 }}>
        <label>{tr('Project folder (the models will work in it)', 'Рабочая папка (модели будут работать в ней)')}</label>
        <div className="row">
          <input className="grow mono" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={PLATFORM === 'win' ? 'C:\\Projects\\my-app' : '/home/me/my-app'} />
          <button
            className="btn secondary"
            onClick={async () => {
              const f = await api.pickFolder()
              if (f) setFolder(f)
            }}
          >
            <Icon name="folder-opened" className="small" /> {tr('Browse…', 'Выбрать…')}
          </button>
        </div>
      </div>
      <div className="field">
        <label>{tr('Project name', 'Название проекта')}</label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('My project', 'Мой проект')} />
      </div>
    </Modal>
  )
}

export function Modals() {
  const modal = useStore((s) => s.modal)
  if (!modal) return null
  switch (modal.kind) {
    case 'profile':
      return <ProfileModal profile={modal.profile} preset={modal.preset} key={modal.profile?.id ?? 'new'} />
    case 'addmember':
      return <AddMemberModal />
    case 'newchat':
      return <NewChatModal />
    case 'newproject':
      return <NewProjectModal />
    case 'settings':
      return <SettingsModal />
  }
}

function SettingsModal() {
  const set = useStore((s) => s.set)
  return (
    <Modal title={tr('Settings', 'Настройки')} width={480} onClose={() => set('modal', null)}>
      <SettingsView library={false} />
    </Modal>
  )
}

export function ConfirmDialog() {
  const req = useStore((s) => s.confirm)
  if (!req) return null
  return (
    <Modal
      title={req.title}
      width={420}
      onClose={() => req.resolve(false)}
      footer={
        <>
          <button className="btn secondary" autoFocus onClick={() => req.resolve(false)}>
            {tr('Cancel', 'Отмена')}
          </button>
          <button className="btn danger" onClick={() => req.resolve(true)}>
            {req.action}
          </button>
        </>
      }
    >
      <p className="confirm-text">{req.text}</p>
    </Modal>
  )
}
