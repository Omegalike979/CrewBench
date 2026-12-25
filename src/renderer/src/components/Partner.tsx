import { PARTNER } from '@shared/partner'
import { tr } from '@shared/i18n'
import { useStore } from '../store'
import { Icon } from './common'

/** Start-screen ad for the partner API provider. */
export function PartnerCard() {
  const set = useStore((s) => s.set)
  return (
    <section className="partner" aria-label={tr(`Ad: ${PARTNER.name}`, `Реклама: ${PARTNER.name}`)}>
      <div className="partner-head">
        <span className="partner-name">{PARTNER.name}</span>
        <span className="ad-tag">{tr('Ad', 'Реклама')}</span>
      </div>
      <p>{tr('One API key and one balance for OpenAI, Anthropic, Google, DeepSeek and xAI models. Handy for putting together a mixed team right away. You pay for the tokens you use.', 'Один API-ключ и общий баланс для моделей OpenAI, Anthropic, Google, DeepSeek и xAI. Удобно, чтобы собрать разную команду сразу. Оплата за использованные токены.')}</p>
      <div className="row">
        <button className="btn small" onClick={() => set('modal', { kind: 'profile', preset: 'partner' })}>
          <Icon name="plug" className="small" /> {tr('Connect', 'Подключить')}
        </button>
        <a className="btn secondary small" href={PARTNER.url} target="_blank" rel="noreferrer">
          {tr('Open website', 'Открыть сайт')} <Icon name="link-external" className="small" />
        </a>
      </div>
    </section>
  )
}
