import { memo, useState, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import type { MemberConfig } from '@shared/types'
import { findMentions } from '@shared/mentions'
import { tr } from '@shared/i18n'
import { Icon } from './common'
import { inkColor } from '../util'

/**
 * Turns @Handle mentions into links with a custom "mention:" scheme (outside code spans/blocks),
 * which the `a` renderer below draws as coloured pills.
 */
function linkMentions(text: string, members: MemberConfig[]): string {
  if (!text.includes('@')) return text
  const targets = [...members.map((m) => ({ id: m.agentId, handle: m.handle })), { id: 'user', handle: 'user' }]
  const parts = text.split(/(```[\s\S]*?```|`[^`\n]*`)/g)
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part
      return part.replace(/(^|[^\p{L}\p{N}_\]])@([\p{L}\p{N}._-]+)/gu, (full, pre: string, token: string) => {
        let t = token
        while (t) {
          const ids = findMentions('@' + t, targets)
          if (ids.length) return `${pre}[@${t}](mention:${ids[0]})${token.slice(t.length)}`
          if (!/[._-]$/.test(t)) break
          t = t.slice(0, -1)
        }
        return full
      })
    })
    .join('')
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  return (
    <pre>
      <button
        className="icon-btn copy"
        title={tr('Copy', 'Копировать')}
        onClick={(e) => {
          const code = (e.currentTarget.parentElement?.querySelector('code')?.textContent ?? '').replace(/\n$/, '')
          void navigator.clipboard.writeText(code)
          setCopied(true)
          setTimeout(() => setCopied(false), 1200)
        }}
      >
        <Icon name={copied ? 'check' : 'copy'} className="small" />
      </button>
      {children}
    </pre>
  )
}

export const Markdown = memo(function Markdown({ text, members, selfId }: { text: string; members?: MemberConfig[]; selfId?: string }) {
  const source = members ? linkMentions(text, members) : text
  return (
    <div className="md selectable">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]}
        urlTransform={(url) => (url.startsWith('mention:') ? url : defaultUrlTransform(url))}
        components={{
          // Not loaded automatically: a remote image URL written by a model could leak data to its host.
          img: ({ src, alt }) =>
            typeof src === 'string' && src ? (
              <a href={src} target="_blank" rel="noreferrer">
                {alt || src}
              </a>
            ) : (
              <span>{alt}</span>
            ),
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ href, children }) => {
            if (href?.startsWith('mention:')) {
              const id = href.slice(8)
              const m = members?.find((x) => x.agentId === id)
              const me = id === 'user' || id === selfId
              return (
                <span className={`mention${me ? ' me' : ''}`} style={m ? ({ ['--m-color' as string]: inkColor(m.color) } as React.CSSProperties) : undefined}>
                  {children}
                </span>
              )
            }
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            )
          }
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  )
})
