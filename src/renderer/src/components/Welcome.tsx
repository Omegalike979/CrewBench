import { useStore } from '../store'
import { api, askConfirm, groupByProvider } from '../util'
import { ColorDot, Icon, Logo, ProviderHeader } from './common'
import { PartnerCard } from './Partner'

export function Welcome() {
  const projects = useStore((s) => s.projects)
  const profiles = useStore((s) => s.profiles)
  const set = useStore((s) => s.set)

  const open = async (id: string): Promise<void> => {
    try {
      await api.openProject(id)
    } catch (e) {
      useStore.getState().toast('error', (e as Error).message)
    }
  }

  const remove = async (id: string, name: string): Promise<void> => {
    const ok = await askConfirm({
      title: `Удалить проект «${name}»?`,
      text: 'Чаты и история моделей будут удалены из CrewBench. Файлы в рабочей папке останутся.',
      action: 'Удалить'
    })
    if (!ok) return
    try {
      await api.deleteProject(id)
      set('projects', await api.listProjects())
    } catch (e) {
      useStore.getState().toast('error', (e as Error).message)
    }
  }

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <header className="hero">
          <Logo size={52} />
          <div className="grow">
            <h1>CrewBench</h1>
            <p>Несколько моделей работают над проектом как одна команда: сами делят задачи, общаются и помогают друг другу.</p>
          </div>
          <button className="icon-btn" title="Настройки" aria-label="Настройки" onClick={() => set('modal', { kind: 'settings' })}>
            <Icon name="settings-gear" />
          </button>
        </header>

        <div className="cols">
          <section>
            <div className="start-actions">
              <button className="start-action primary" onClick={() => set('modal', { kind: 'newproject' })}>
                <Icon name="new-folder" />
                <span>
                  <b>Новый проект</b>
                  <small>Выберите папку, в которой будет работать команда</small>
                </span>
              </button>
              <button className="start-action" onClick={() => set('modal', { kind: 'profile' })}>
                <Icon name="plug" />
                <span>
                  <b>Подключить модель</b>
                  <small>Base URL, ключ и имя модели</small>
                </span>
              </button>
            </div>

            <h2>Недавние проекты</h2>
            {projects.length === 0 && <div className="empty-note">Здесь появятся проекты, которые вы откроете.</div>}
            {projects.map((p) => (
              <div key={p.id} className="proj-row">
                <button className="proj-open" onClick={() => void open(p.id)} title={p.workspace}>
                  <Icon name="folder" />
                  <span className="txt">
                    <span className="n">{p.name}</span>
                    <span className="p">{p.workspace}</span>
                  </span>
                </button>
                <button className="icon-btn del" title="Удалить проект из списка" aria-label={`Удалить проект ${p.name}`} onClick={() => void remove(p.id, p.name)}>
                  <Icon name="trash" className="small" />
                </button>
              </div>
            ))}
          </section>

          <section>
            <div className="h2-row">
              <h2>Библиотека моделей</h2>
              {profiles.length > 0 && (
                <button className="btn ghost small" onClick={() => set('modal', { kind: 'profile' })}>
                  <Icon name="add" className="small" /> Добавить
                </button>
              )}
            </div>
            {profiles.length === 0 ? (
              <div className="empty-note">Подключите Claude, OpenAI, Kimi, DeepSeek, локальную модель или любой совместимый сервер, затем добавьте их в команду проекта.</div>
            ) : (
              <div className="card library">
                {groupByProvider(profiles).map((g) => (
                  <div key={g.label} className="provider-group">
                    <ProviderHeader label={g.label} count={g.items.length} />
                    {g.items.map((p) => (
                      <button key={p.id} className="list-row" onClick={() => set('modal', { kind: 'profile', profile: p })}>
                        <ColorDot color={p.color} />
                        <span className="label">{p.name}</span>
                        <span className="muted mono model">{p.model}</span>
                        {!p.hasKey && <Icon name="key" className="small" title="Ключ не задан" style={{ color: 'var(--warn)' }} />}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
            <PartnerCard />
          </section>
        </div>

        <ul className="facts">
          <li>
            <b>Задача в #general</b>Модели обсуждают её и сами распределяют роли.
          </li>
          <li>
            <b>Вы в приоритете</b>На ваше сообщение ответят, даже если модель занята.
          </li>
          <li>
            <b>Права у каждой свои</b>Read-only, Auto или Full.
          </li>
        </ul>
      </div>
    </div>
  )
}
