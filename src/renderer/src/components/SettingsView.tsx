import { useEffect, useState } from 'react'
import type { AppSettings } from '@shared/types'
import { tr } from '@shared/i18n'
import { useStore } from '../store'
import { api, changeLanguage, groupByProvider, PLATFORM } from '../util'
import { ColorDot, Icon, NumberField, ProviderHeader } from './common'

export function SettingsView({ library = true }: { library?: boolean }) {
  const settings = useStore((s) => s.settings)
  const profiles = useStore((s) => s.profiles)
  const set = useStore((s) => s.set)
  const [local, setLocal] = useState<AppSettings | null>(settings)

  useEffect(() => setLocal(settings), [settings])
  if (!local) return null

  const save = async (patch: Partial<AppSettings>): Promise<void> => {
    const next = await api.saveSettings(patch)
    set('settings', next)
  }

  return (
    <div className={library ? 'settings side' : 'settings'}>
      <div className="field">
        <label>{tr('Interface language', 'Язык интерфейса')}</label>
        <select value={local.language} onChange={(e) => void changeLanguage(e.target.value as AppSettings['language'])}>
          <option value="en">English</option>
          <option value="ru">Русский</option>
        </select>
      </div>
      <div className="field">
        <label>{tr('Your name (the models see it)', 'Ваше имя (видят модели)')}</label>
        <input value={local.userName} onChange={(e) => setLocal({ ...local, userName: e.target.value })} onBlur={() => void save({ userName: local.userName.trim() || 'User' })} />
      </div>
      {PLATFORM === 'win' && <div className="field">
        <label>{tr('Shell for model commands', 'Оболочка для команд моделей')}</label>
        <select value={local.shell} onChange={(e) => void save({ shell: e.target.value as AppSettings['shell'] })}>
          <option value="auto">{tr('Auto (Git Bash if installed, otherwise PowerShell)', 'Авто (Git Bash, если установлен, иначе PowerShell)')}</option>
          <option value="bash">Git Bash</option>
          <option value="powershell">PowerShell</option>
          <option value="cmd">cmd.exe</option>
        </select>
        <span className="hint">{tr('Models already in a conversation are told about the new shell only after their context is compacted.', 'Для уже идущих разговоров моделей новая оболочка будет упомянута только после сжатия контекста.')}</span>
      </div>}
      <div className="field">
        <label>{tr('Auto-compact context when it is this full, %', 'Автосжатие контекста при заполнении, %')}</label>
        <NumberField min={40} max={95} value={local.autoCompactPercent} onCommit={(autoCompactPercent) => void save({ autoCompactPercent })} />
        <span className="hint">{tr('Compaction keeps as much as possible: about 10% of the context (8–32k tokens), not a couple of paragraphs.', 'Сжатие сохраняет максимум информации: ~10% от контекста (8–32k токенов), а не пару абзацев.')}</span>
      </div>
      <div className="field">
        <label>{tr('Maximum steps per model turn', 'Максимум шагов за один заход модели')}</label>
        <NumberField min={10} max={2000} value={local.maxStepsPerTurn} onCommit={(maxStepsPerTurn) => void save({ maxStepsPerTurn })} />
        <span className="hint">{tr('Protection from endless loops: the model pauses when it reaches the limit.', 'Предохранитель от бесконечных циклов: при достижении модель встаёт на паузу.')}</span>
      </div>

      {library && <div>
        <div className="row" style={{ marginBottom: 6 }}>
          <span className="grow strong">
            {tr('Model library', 'Библиотека моделей')}
          </span>
          <button className="icon-btn" title={tr('Add connection', 'Добавить подключение')} onClick={() => set('modal', { kind: 'profile' })}>
            <Icon name="add" className="small" />
          </button>
        </div>
        {profiles.length === 0 && <div className="faint" style={{ fontSize: 12 }}>{tr('Nothing here yet.', 'Пока пусто.')}</div>}
        {groupByProvider(profiles).map((g) => (
          <div key={g.label} className="provider-group">
            <ProviderHeader label={g.label} count={g.items.length} />
            {g.items.map((p) => (
              <div key={p.id} className="list-row" style={{ paddingLeft: 4 }} onClick={() => set('modal', { kind: 'profile', profile: p })}>
                <ColorDot color={p.color} />
                <span className="label">{p.name}</span>
                <span className="muted mono" style={{ fontSize: 11, maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {p.model}
                </span>
                {!p.hasKey && <Icon name="key" className="small" title={tr('No API key', 'Ключ не задан')} style={{ color: 'var(--warn)' }} />}
              </div>
            ))}
          </div>
        ))}
      </div>}
    </div>
  )
}
