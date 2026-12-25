import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@vscode/codicons/dist/codicon.css'
import './styles/app.css'
import { App } from './App'
import { useStore } from './store'
import { api, applyLanguage, PLATFORM } from './util'

document.documentElement.dataset.platform = PLATFORM

// Settings come first so the first frame is already in the right language.
void api
  .getSettings()
  .then((settings) => {
    applyLanguage(settings.language)
    useStore.getState().set('settings', settings)
  })
  .catch((e) => console.error('[settings]', e))
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>
    )
  })
