import type { CrewApi } from '../shared/ipc'

declare global {
  interface Window {
    crew: CrewApi
  }
}

export {}
