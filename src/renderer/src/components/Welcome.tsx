import { useStore } from '../store'
import { api, askConfirm, groupByProvider } from '../util'
import { ColorDot, Icon, Logo, ProviderHeader } from './common'
import { PartnerCard } from './Partner'
import { tr } from '@shared/i18n'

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
      title: tr(`Delete project “${name}”?`, `Удалить проект «${name}»?`),
      text: tr('Chats and model history will be deleted from CrewBench. Files in the project folder stay.', 'Чаты и история моделей будут удалены из CrewBench. Файлы в рабочей папке останутся.'),
      action: tr('Delete', 'Удалить')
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
            <p>{tr('Several models work on your project as one team: they split the tasks, talk to each other and help each other out.', 'Несколько моделей работают над проектом как одна команда: сами делят задачи, общаются и помогают друг другу.')}</p>
          </div>
          <button className="icon-btn" title={tr('Settings', 'Настройки')} aria-label={tr('Settings', 'Настройки')} onClick={() => set('modal', { kind: 'settings' })}>
            <Icon name="settings-gear" />
          </button>
        </header>

        <div className="cols">
          <section>
            <div className="start-actions">
              <button className="start-action primary" onClick={() => set('modal', { kind: 'newproject' })}>
                <Icon name="new-folder" />
                <span>
                  <b>{tr('New project', 'Новый проект')}</b>
                  <small>{tr('Choose the folder the team will work in', 'Выберите папку, в которой будет работать команда')}</small>
                </span>
              </button>
              <button className="start-action" onClick={() => set('modal', { kind: 'profile' })}>
                <Icon name="plug" />
                <span>
                  <b>{tr('Connect a model', 'Подключить модель')}</b>
                  <small>{tr('Base URL, API key and model ID', 'Base URL, ключ и имя модели')}</small>
                </span>
              </button>
            </div>

            <h2>{tr('Recent projects', 'Недавние проекты')}</h2>
            {projects.length === 0 && <div className="empty-note">{tr('Projects you open will appear here.', 'Здесь появятся проекты, которые вы откроете.')}</div>}
            {projects.map((p) => (
              <div key={p.id} className="proj-row">
                <button className="proj-open" onClick={() => void open(p.id)} title={p.workspace}>
                  <Icon name="folder" />
                  <span className="txt">
                    <span className="n">{p.name}</span>
                    <span className="p">{p.workspace}</span>
                  </span>
                </button>
                <button className="icon-btn del" title={tr('Delete project', 'Удалить проект из списка')} aria-label={tr(`Delete project ${p.name}`, `Удалить проект ${p.name}`)} onClick={() => void remove(p.id, p.name)}>
                  <Icon name="trash" className="small" />
                </button>
              </div>
            ))}
          </section>

          <section>
            <div className="h2-row">
              <h2>{tr('Model library', 'Библиотека моделей')}</h2>
              {profiles.length > 0 && (
                <button className="btn ghost small" onClick={() => set('modal', { kind: 'profile' })}>
                  <Icon name="add" className="small" /> {tr('Add', 'Добавить')}
                </button>
              )}
            </div>
            {profiles.length === 0 ? (
              <div className="empty-note">{tr('Connect Claude, OpenAI, Kimi, DeepSeek, a local model or any compatible server, then add them to a project team.', 'Подключите Claude, OpenAI, Kimi, DeepSeek, локальную модель или любой совместимый сервер, затем добавьте их в команду проекта.')}</div>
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
                        {!p.hasKey && <Icon name="key" className="small" title={tr('No API key', 'Ключ не задан')} style={{ color: 'var(--warn)' }} />}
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
            <b>{tr('Task in #general', 'Задача в #general')}</b>{tr('The models discuss it and split the roles themselves.', 'Модели обсуждают её и сами распределяют роли.')}
          </li>
          <li>
            <b>{tr('You come first', 'Вы в приоритете')}</b>{tr('Your message gets an answer even when a model is busy.', 'На ваше сообщение ответят, даже если модель занята.')}
          </li>
          <li>
            <b>{tr('Permissions per model', 'Права у каждой свои')}</b>{tr('Read-only, Auto or Full.', 'Read-only, Auto или Full.')}
          </li>
        </ul>
      </div>
    </div>
  )
}
