import { useState } from 'react'
import { format, parseISO } from 'date-fns'
import { X } from 'lucide-react'
import { contextMatches, type KnownContext } from '../lib/contextIndex'
import { localId } from '../lib/local/store'
import type { ReviewContext } from '../lib/speak'

type Props = {
  context: ReviewContext
  draft: string
  disabled: boolean
  /** What earlier captures approved on this device. */
  known: KnownContext[]
  /** Mentions this task asks about. One shared with an earlier task is asked there. */
  ask: Set<string>
  onResolve: (entityId: string, knownId: string | null) => void
  onChange: (context: ReviewContext) => void
}

/** Where a known name comes from, in the user's own words. */
export function sourceLabel({ source, alongside }: Pick<KnownContext, 'source' | 'alongside'>) {
  return [`“${source.title}”`, format(new Date(source.createdAt), 'MMM d'),
    ...(alongside.length ? [`with ${alongside.slice(0, 2).join(', ')}`] : [])].join(' · ')
}

export const contextKinds = { person: 'Person', company: 'Company', project: 'Project', topic: 'Topic' }

export default function CaptureContextReview({ context, draft, disabled, known, ask, onResolve, onChange }: Props) {
  const [editing, setEditing] = useState<number | null>(null)
  const { links, deadline } = context
  const selected = editing === null ? undefined : links[editing]
  const before = (entityId: string) => known.find(entry => entry.id === entityId)
  const earlier = selected && before(selected.entityId)
  const questions = links.flatMap(link => {
    if (!ask.has(link.entityId) || link.separate || !link.name.trim() || before(link.entityId)) return []
    const matches = contextMatches(known, link)
    return matches.length ? [{ link, matches }] : []
  })
  const quote = ({ start, length }: { start: number; length: number }) =>
    draft.trim().slice(start, start + length)

  function remove(index: number) {
    setEditing(null)
    onChange({ ...context, links: links.filter((_, i) => i !== index) })
  }

  function rename(name: string) {
    // Editing one shared suggestion must not rename another task's entity, nor
    // teach an earlier one a new name. The new name may match someone else.
    onChange({ ...context, links: links.map(({ separate: _asked, ...link }, i) => i !== editing
      ? (_asked ? { ...link, separate: _asked } : link)
      : { ...link, name, corrected: true, entityId: link.corrected && !before(link.entityId) ? link.entityId : localId() }) })
  }

  if (!links.length && !deadline) return null
  return (
    <fieldset disabled={disabled} className="mt-1 min-w-0 space-y-2">
      <legend className="sr-only">Suggested context</legend>
      {deadline && (
        <div className="flex items-center gap-1 text-sm font-medium text-ink">
          {`Due ${format(parseISO(deadline.date), 'EEE, MMM d')}${deadline.time ? ` · ${deadline.time}` : ''}`}
          <button type="button" aria-label="Remove deadline" className="grid h-11 w-11 place-items-center text-ink-muted"
            onClick={() => onChange({ ...context, deadline: null })}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {links.map((link, index) => (
          <div key={index} className="flex max-w-full items-center rounded-2xl bg-accent/10 text-sm text-ink">
            <button type="button" aria-expanded={editing === index} disabled={disabled}
              onClick={() => setEditing(editing === index ? null : index)}
              className="min-h-11 min-w-0 break-words px-3 py-1 text-left">
              <span className="block text-xs text-ink-muted">{contextKinds[link.kind]}{link.kind === 'person' && ' · ' + link.role}{before(link.entityId) && ' · seen before'}</span>
              <bdi className="font-medium">{link.name.trim() || 'No link'}</bdi>
            </button>
            <button type="button" aria-label={`Remove link to ${link.name}`} onClick={() => remove(index)}
              className="grid h-11 w-11 shrink-0 place-items-center text-ink-muted hover:text-state-danger">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
      {editing === null && questions.map(({ link, matches }) => (
        <div key={link.entityId} role="group" aria-label={`Is this the same ${link.name}?`} className="rounded-2xl bg-sunken px-3 py-2 text-sm text-ink">
          <p className="py-1">Is this the same <bdi className="font-medium">{link.name}</bdi>?</p>
          {matches.map(match => (
            <button key={match.id} type="button" onClick={() => onResolve(link.entityId, match.id)}
              className="block min-h-11 w-full border-t border-line py-2 text-left">
              <bdi className="font-medium">{match.name}</bdi>
              <span dir="auto" className="block break-words text-xs text-ink-muted">{sourceLabel(match)}</span>
            </button>
          ))}
          <button type="button" onClick={() => onResolve(link.entityId, null)}
            className="min-h-11 w-full border-t border-line text-left font-medium text-accent">
            No, a different {contextKinds[link.kind].toLowerCase()}
          </button>
        </div>
      ))}
      {selected && (
        <div className="rounded-2xl bg-sunken px-3 pt-3">
          <input aria-label={`${contextKinds[selected.kind]} name`} dir="auto" maxLength={120}
            className="input-field min-h-11 w-full" value={selected.name}
            onChange={event => rename(event.target.value)} />
          {earlier && (
            <div className="mt-2 text-sm text-ink-muted">
              <p dir="auto" className="break-words">Same as in {sourceLabel(earlier)}</p>
              <button type="button" className="min-h-11 font-medium text-accent"
                onClick={() => onResolve(selected.entityId, null)}>Not the same</button>
            </div>
          )}
          {draft && (
            <p className="mt-2 break-words text-sm text-ink-muted">
              From your dictation · <q dir="auto">{quote(selected.mention)}</q>
              {quote(selected.evidence) !== quote(selected.mention) && <> · <q dir="auto">{quote(selected.evidence)}</q></>}
            </p>
          )}
          <button type="button" className="min-h-11 w-full text-right text-sm font-semibold text-accent"
            onClick={() => selected.name.trim() ? setEditing(null) : remove(editing!)}>
            {selected.name.trim() ? 'Done' : 'Remove link'}
          </button>
        </div>
      )}
    </fieldset>
  )
}
