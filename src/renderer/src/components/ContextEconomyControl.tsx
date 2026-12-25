import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { ContextEconomyConfig, MemberConfig } from '@shared/types'
import { CONTEXT_ECONOMY_FOCUSES, CONTEXT_ECONOMY_LEVELS, normalizeContextEconomy } from '@shared/contextEconomy'
import { tr } from '@shared/i18n'
import { useStore } from '../store'
import { api } from '../util'
import { Icon, Modal } from './common'

/** Per-agent context policy; project member events are the source of truth. */
export function ContextEconomyControl({ member }: { member: MemberConfig }) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const config = normalizeContextEconomy(member.contextEconomy)
  const level = CONTEXT_ECONOMY_LEVELS.find((item) => item.id === config.level)!
  const focus = CONTEXT_ECONOMY_FOCUSES.find((item) => item.id === config.focus)!
  const limitLabel = tr(`${level.maxTokens / 1000}k`, `${level.maxTokens / 1000}к`)

  async function save(patch: Partial<ContextEconomyConfig>): Promise<void> {
    setSaving(true)
    try {
      await api.setContextEconomy(member.agentId, { ...config, ...patch })
    } catch (error) {
      useStore.getState().toast('error', tr(`Could not save context economy: ${(error as Error).message}`, `Не удалось сохранить экономию контекста: ${(error as Error).message}`))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className={`context-economy-control${config.enabled ? ' enabled' : ''}`}>
        <label className="check" title={tr(`Context economy · ${level.label} · up to ${limitLabel} tokens`, `Экономия контекста · ${level.label} · максимум ${limitLabel} токенов`)}>
          <input type="checkbox" checked={config.enabled} disabled={saving} onChange={(event) => void save({ enabled: event.target.checked })} />
          <span>{tr('Context economy', 'Экономия контекста')}</span>
        </label>
        {config.enabled && <span className="context-economy-limit" title={tr(`${level.label}: up to ${limitLabel} tokens`, `${level.label}: максимум ${limitLabel} токенов`)}>{limitLabel}</span>}
        <button
          className="icon-btn"
          type="button"
          title={tr('Context economy settings', 'Настройки экономии контекста')}
          aria-label={tr(`Context economy settings for ${member.name}`, `Настройки экономии контекста для ${member.name}`)}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <Icon name="ellipsis" />
        </button>
      </div>
      {open && createPortal(
        <Modal
          title={tr('Context economy', 'Экономия контекста')}
          width={500}
          onClose={() => setOpen(false)}
          footer={<button className="btn secondary small" onClick={() => setOpen(false)}>{tr('Done', 'Готово')}</button>}
        >
          <div className="context-economy-settings">
            <div className="context-economy-agent">{tr('Settings for ', 'Настройки для ')}<strong>{member.name}</strong></div>
            <label className="check context-economy-toggle">
              <input type="checkbox" checked={config.enabled} disabled={saving} onChange={(event) => void save({ enabled: event.target.checked })} />
              <span>{tr('Turn on context economy', 'Включить экономию контекста')}</span>
            </label>
            <div className="field">
              <label htmlFor={`economy-level-${member.agentId}`}>{tr('Economy level', 'Уровень экономии')}</label>
              <select
                id={`economy-level-${member.agentId}`}
                value={config.level}
                disabled={saving}
                onChange={(event) => void save({ level: event.target.value as ContextEconomyConfig['level'] })}
              >
                {CONTEXT_ECONOMY_LEVELS.map((item) => <option key={item.id} value={item.id}>{item.label} — {tr(`up to ${item.maxTokens / 1000}k tokens`, `максимум ${item.maxTokens / 1000}к токенов`)}</option>)}
              </select>
              <div className="hint">{tr('The higher the level, the fewer details the model keeps in context.', 'Чем выше уровень, тем меньше деталей агент держит в контексте.')}</div>
            </div>
            <div className="field">
              <label htmlFor={`economy-focus-${member.agentId}`}>{tr('What to cut most', 'На чём больше экономить')}</label>
              <select
                id={`economy-focus-${member.agentId}`}
                value={config.focus}
                disabled={saving}
                onChange={(event) => void save({ focus: event.target.value as ContextEconomyConfig['focus'] })}
              >
                {CONTEXT_ECONOMY_FOCUSES.map((item) => <option key={item.id} value={item.id}>{item.label}{item.id === 'standard' ? tr(' (recommended)', ' — рекомендуется') : ''}</option>)}
              </select>
              <div className="hint">{focus.description}</div>
            </div>
            <div className="context-economy-explanation">
              {tr('The context is trimmed on your computer, with no extra requests to the model. The limit covers the system prompt, messages, tools and room for the reply; token counts are estimates.', 'Контекст сокращается локально, без дополнительных запросов к модели. В лимит входят системный промпт, сообщения, инструменты и резерв для ответа; число токенов оценивается приблизительно.')}
            </div>
            <div className="context-economy-explanation">
              {tr('The model\'s memory is kept separately in CrewBench data for this project. It can save important notes and read them when needed.', 'Память агента хранится отдельно в данных CrewBench для этого проекта. Агент может сохранять важные заметки и читать их по необходимости.')}
            </div>
            {(config.level === 'very-high' || config.level === 'extreme') && (
              <div className="context-economy-caution">
                <Icon name="warning" className="small" />
                <span>{config.level === 'extreme' ? tr('1k tokens is an extreme setting: a complex task or a large file may not fit at all.', '1к токенов — крайний режим: даже сложная задача или большой файл могут не поместиться целиком.') : tr('With a 5k token limit the model can lose important details of complex tasks.', 'При лимите 5к токенов агент может терять важные детали сложных задач.')}</span>
              </div>
            )}
            <div className="context-economy-save-state" aria-live="polite">{saving ? tr('Saving…', 'Сохраняется…') : tr('Changes are saved automatically', 'Изменения сохраняются автоматически')}</div>
          </div>
        </Modal>,
        document.body
      )}
    </>
  )
}
