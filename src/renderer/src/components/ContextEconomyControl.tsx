import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { ContextEconomyConfig, MemberConfig } from '@shared/types'
import { CONTEXT_ECONOMY_FOCUSES, CONTEXT_ECONOMY_LEVELS, normalizeContextEconomy } from '@shared/contextEconomy'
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
  const limitLabel = `${level.maxTokens / 1000}к`

  async function save(patch: Partial<ContextEconomyConfig>): Promise<void> {
    setSaving(true)
    try {
      await api.setContextEconomy(member.agentId, { ...config, ...patch })
    } catch (error) {
      useStore.getState().toast('error', `Не удалось сохранить экономию контекста: ${(error as Error).message}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className={`context-economy-control${config.enabled ? ' enabled' : ''}`}>
        <label className="check" title={`Экономия контекста · ${level.label} · максимум ${limitLabel} токенов`}>
          <input type="checkbox" checked={config.enabled} disabled={saving} onChange={(event) => void save({ enabled: event.target.checked })} />
          <span>Экономия контекста</span>
        </label>
        {config.enabled && <span className="context-economy-limit" title={`${level.label}: максимум ${limitLabel} токенов`}>{limitLabel}</span>}
        <button
          className="icon-btn"
          type="button"
          title="Настройки экономии контекста"
          aria-label={`Настройки экономии контекста для ${member.name}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <Icon name="ellipsis" />
        </button>
      </div>
      {open && createPortal(
        <Modal
          title="Экономия контекста"
          width={500}
          onClose={() => setOpen(false)}
          footer={<button className="btn secondary small" onClick={() => setOpen(false)}>Готово</button>}
        >
          <div className="context-economy-settings">
            <div className="context-economy-agent">Настройки для <strong>{member.name}</strong></div>
            <label className="check context-economy-toggle">
              <input type="checkbox" checked={config.enabled} disabled={saving} onChange={(event) => void save({ enabled: event.target.checked })} />
              <span>Включить экономию контекста</span>
            </label>
            <div className="field">
              <label htmlFor={`economy-level-${member.agentId}`}>Уровень экономии</label>
              <select
                id={`economy-level-${member.agentId}`}
                value={config.level}
                disabled={saving}
                onChange={(event) => void save({ level: event.target.value as ContextEconomyConfig['level'] })}
              >
                {CONTEXT_ECONOMY_LEVELS.map((item) => <option key={item.id} value={item.id}>{item.label} — максимум {item.maxTokens / 1000}к токенов</option>)}
              </select>
              <div className="hint">Чем выше уровень, тем меньше деталей агент держит в контексте.</div>
            </div>
            <div className="field">
              <label htmlFor={`economy-focus-${member.agentId}`}>На чём больше экономить</label>
              <select
                id={`economy-focus-${member.agentId}`}
                value={config.focus}
                disabled={saving}
                onChange={(event) => void save({ focus: event.target.value as ContextEconomyConfig['focus'] })}
              >
                {CONTEXT_ECONOMY_FOCUSES.map((item) => <option key={item.id} value={item.id}>{item.label}{item.id === 'standard' ? ' — рекомендуется' : ''}</option>)}
              </select>
              <div className="hint">{focus.description}</div>
            </div>
            <div className="context-economy-explanation">
              Контекст сокращается локально, без дополнительных запросов к модели. В лимит входят системный промпт, сообщения, инструменты и резерв для ответа; число токенов оценивается приблизительно.
            </div>
            <div className="context-economy-explanation">
              Память агента хранится отдельно в данных CrewBench для этого проекта. Агент может сохранять важные заметки и читать их по необходимости.
            </div>
            {(config.level === 'very-high' || config.level === 'extreme') && (
              <div className="context-economy-caution">
                <Icon name="warning" className="small" />
                <span>{config.level === 'extreme' ? '1к токенов — крайний режим: даже сложная задача или большой файл могут не поместиться целиком.' : 'При лимите 5к токенов агент может терять важные детали сложных задач.'}</span>
              </div>
            )}
            <div className="context-economy-save-state" aria-live="polite">{saving ? 'Сохраняется…' : 'Изменения сохраняются автоматически'}</div>
          </div>
        </Modal>,
        document.body
      )}
    </>
  )
}
