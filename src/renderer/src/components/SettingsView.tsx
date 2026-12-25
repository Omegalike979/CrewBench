import { useEffect, useState } from 'react'
import type { AppSettings } from '@shared/types'
import { useStore } from '../store'
import { api, groupByProvider, PLATFORM } from '../util'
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
        <label>Ваше имя (видят модели)</label>
        <input value={local.userName} onChange={(e) => setLocal({ ...local, userName: e.target.value })} onBlur={() => void save({ userName: local.userName.trim() || 'User' })} />
      </div>
      {PLATFORM === 'win' && <div className="field">
        <label>Оболочка для команд моделей</label>
        <select value={local.shell} onChange={(e) => void save({ shell: e.target.value as AppSettings['shell'] })}>
          <option value="auto">Авто (Git Bash, если установлен, иначе PowerShell)</option>
          <option value="bash">Git Bash</option>
          <option value="powershell">PowerShell</option>
          <option value="cmd">cmd.exe</option>
        </select>
        <span className="hint">Для уже идущих разговоров моделей новая оболочка будет упомянута только после сжатия контекста.</span>
      </div>}
      <div className="field">
        <label>Автосжатие контекста при заполнении, %</label>
        <NumberField min={40} max={95} value={local.autoCompactPercent} onCommit={(autoCompactPercent) => void save({ autoCompactPercent })} />
        <span className="hint">Сжатие сохраняет максимум информации: ~10% от контекста (8–32k токенов), а не пару абзацев.</span>
      </div>
      <div className="field">
        <label>Максимум шагов за один заход модели</label>
        <NumberField min={10} max={2000} value={local.maxStepsPerTurn} onCommit={(maxStepsPerTurn) => void save({ maxStepsPerTurn })} />
        <span className="hint">Предохранитель от бесконечных циклов: при достижении модель встаёт на паузу.</span>
      </div>

      {library && <div>
        <div className="row" style={{ marginBottom: 6 }}>
          <span className="grow strong">
            Библиотека моделей
          </span>
          <button className="icon-btn" title="Добавить подключение" onClick={() => set('modal', { kind: 'profile' })}>
            <Icon name="add" className="small" />
          </button>
        </div>
        {profiles.length === 0 && <div className="faint" style={{ fontSize: 12 }}>Пока пусто.</div>}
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
                {!p.hasKey && <Icon name="key" className="small" title="Ключ не задан" style={{ color: 'var(--warn)' }} />}
              </div>
            ))}
          </div>
        ))}
      </div>}
    </div>
  )
}
