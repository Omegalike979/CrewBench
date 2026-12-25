import { useEffect, useMemo, useState } from 'react'
import hljs from 'highlight.js/lib/common'
import { api } from '../util'
import { Icon } from './common'
import { tr } from '@shared/i18n'

const EXT_LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  cs: 'csharp',
  cpp: 'cpp',
  c: 'c',
  h: 'c',
  json: 'json',
  md: 'markdown',
  css: 'css',
  scss: 'scss',
  html: 'xml',
  xml: 'xml',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'bash',
  ps1: 'powershell',
  sql: 'sql',
  toml: 'ini',
  ini: 'ini',
  swift: 'swift',
  php: 'php',
  rb: 'ruby'
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Read-only file preview with syntax highlighting; auto-refreshes when models change files. */
export function FileView({ path }: { path: string }) {
  const [data, setData] = useState<{ text: string; truncated: boolean; binary: boolean } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    const load = (): void => {
      api
        .readFile(path)
        .then((d) => alive && (setData(d), setError('')))
        .catch((e: Error) => alive && setError(e.message))
    }
    load()
    window.addEventListener('crew:files-changed', load)
    return () => {
      alive = false
      window.removeEventListener('crew:files-changed', load)
    }
  }, [path])

  const lines = useMemo(() => {
    if (!data || data.binary) return []
    const ext = path.split('.').pop()?.toLowerCase() ?? ''
    const lang = EXT_LANG[ext]
    let html: string
    try {
      html = lang && hljs.getLanguage(lang) && data.text.length < 400_000 ? hljs.highlight(data.text, { language: lang }).value : escapeHtml(data.text)
    } catch {
      html = escapeHtml(data.text)
    }
    // Split highlighted HTML into lines while keeping open spans balanced across line breaks.
    const out: string[] = []
    const open: string[] = []
    for (const raw of html.split('\n')) {
      const line = open.join('') + raw
      for (const m of raw.matchAll(/<span[^>]*>|<\/span>/g)) {
        if (m[0] === '</span>') open.pop()
        else open.push(m[0])
      }
      out.push(line + '</span>'.repeat(open.length))
    }
    return out
  }, [data, path])

  return (
    <div className="center">
      <div className="file-head">
        <Icon name="file" className="small" />
        <span className="mono">{path}</span>
        <span className="grow" />
        <span className="faint">{tr('view only · updates automatically', 'только просмотр · обновляется автоматически')}</span>
        <button className="icon-btn" title={tr('Open in default app', 'Открыть в системе')} onClick={() => void api.openExternal(path)}>
          <Icon name="link-external" className="small" />
        </button>
      </div>
      <div className="file-view selectable">
        {error && <div className="empty-state">{error}</div>}
        {data?.binary && <div className="empty-state">{tr('Binary file', 'Бинарный файл')}</div>}
        {data && !data.binary && (
          <pre>
            {lines.map((l, i) => (
              <span className="ln" key={i} dangerouslySetInnerHTML={{ __html: l || ' ' }} />
            ))}
          </pre>
        )}
        {data?.truncated && <div className="empty-state">{tr('Only part of the file is shown (over 1 MB)', 'Файл показан не полностью (больше 1 МБ)')}</div>}
      </div>
    </div>
  )
}
