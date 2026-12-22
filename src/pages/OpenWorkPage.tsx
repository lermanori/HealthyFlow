import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { contextKinds, sourceLabel } from '../components/CaptureContextReview'
import { useAuth } from '../context/AuthContext'
import { CAPTURE_HISTORY_DAYS } from '../lib/captureHistory'
import { knownContexts, outstanding, sameName, type OpenItem } from '../lib/contextIndex'
import { unlinkContext } from '../lib/local/day'
import { localDayUser } from '../lib/local/services'
import { loadLocalDatabase } from '../lib/local/store'
import { readRememberedSessionUser } from '../lib/session'
import { CALENDAR_INBOX_QUERY_KEY, DAY_SUMMARY_QUERY_KEY, taskService } from '../services/api'

/** What a question on the Speak screen hands over. Another account never reads it. */
export type OpenWorkState = { owner: string; name: string }

const day = (createdAt: string) => new Date(createdAt).toLocaleDateString('en', { month: 'short', day: 'numeric' })
const inHistory = (createdAt: string) => Date.now() - Date.parse(createdAt) < CAPTURE_HISTORY_DAYS * 24 * 60 * 60 * 1000

/** What is still open with a person, company, project or topic. Read from this device only. */
export default function OpenWorkPage() {
  const { user } = useAuth()
  const { key } = useLocation()
  return user ? <OpenWork key={user.id + key} owner={user.id} /> : null
}

function OpenWork({ owner }: { owner: string }) {
  const queryClient = useQueryClient()
  const asked = useLocation().state as OpenWorkState | null
  const question = asked?.owner === owner ? asked.name : ''
  const [search, setSearch] = useState(question)
  const [chosen, setChosen] = useState<string | null>(null)
  const [done, setDone] = useState<{ taskId: string; title: string } | null>(null)
  const onDevice = localDayUser() === owner

  function checkOwner() {
    if (localDayUser() !== owner || readRememberedSessionUser()?.id !== owner) throw new Error('Session closed')
  }
  const work = useQuery({
    // Under the inbox key, so a save, a completion or a sync refreshes it.
    queryKey: [...CALENDAR_INBOX_QUERY_KEY, 'open-work', owner],
    queryFn: async () => {
      checkOwner()
      const database = await loadLocalDatabase(owner)
      checkOwner()
      return database
    },
    enabled: onDevice,
    networkMode: 'always',
    retry: false,
    staleTime: 0,
    gcTime: 0,
  })
  const refresh = () => Promise.all([CALENDAR_INBOX_QUERY_KEY, DAY_SUMMARY_QUERY_KEY, ['tasks']]
    .map(queryKey => queryClient.invalidateQueries({ queryKey })))
  const complete = useMutation({
    networkMode: 'always',
    mutationFn: async ({ taskId, completed }: { taskId: string; title: string; completed: boolean }) => {
      checkOwner()
      await (completed ? taskService.completeTask(taskId) : taskService.updateTask(taskId, { completed: false }))
    },
    onSuccess: (_result, { taskId, title, completed }) => setDone(completed ? { taskId, title } : null),
    onSettled: refresh,
  })
  const unlink = useMutation({
    networkMode: 'always',
    mutationFn: async ({ taskId, entityId }: { taskId: string; entityId: string }) => {
      checkOwner()
      await unlinkContext(owner, taskId, entityId)
    },
    onSettled: refresh,
  })
  const busy = complete.isPending || unlink.isPending

  const known = work.data ? knownContexts(work.data) : []
  const typed = search.trim().toLowerCase()
  const matches = known.filter(entry => entry.aliases.some(alias =>
    sameName(alias, search) || alias.toLowerCase().includes(typed)))
  // A question that fits one name is answered at once. Namesakes are chosen between.
  const answers = question && search === question ? known.filter(entry => entry.aliases.some(alias => sameName(alias, question))) : []
  const selected = known.find(entry => entry.id === (chosen ?? (answers.length === 1 ? answers[0].id : null)))
  const open = work.data && selected ? outstanding(work.data, selected.id) : []

  const item = (task: OpenItem) => (
    <li key={task.taskId} className="py-3">
      <p dir="auto" className="break-words font-medium text-ink">{task.title}</p>
      <p dir="auto" className="break-words text-sm text-ink-muted">
        {task.via
          ? <>Through <bdi>{task.via.project}</bdi> · linked in “<bdi>{task.via.source.title}</bdi>”, {day(task.via.source.createdAt)}</>
          : <>Names <bdi>{selected?.name}</bdi> · added {day(task.createdAt)}</>}
      </p>
      <div className="flex flex-wrap gap-x-4 text-sm font-medium text-accent">
        <button type="button" className="min-h-11" disabled={busy} aria-label={`Mark done: ${task.title}`}
          onClick={() => complete.mutate({ taskId: task.taskId, title: task.title, completed: true })}>Mark done</button>
        {inHistory(task.createdAt) && (
          <Link to="/history" state={{ owner, captureId: task.captureId, taskId: task.taskId }}
            aria-label={`Source: ${task.title}`} className="inline-flex min-h-11 items-center">Source</Link>
        )}
        {!task.via && selected && (
          <button type="button" className="min-h-11 text-ink-muted" disabled={busy} aria-label={`Remove link: ${task.title}`}
            onClick={() => {
              if (window.confirm(`Remove the link to ${selected.name}? The task stays.`)) unlink.mutate({ taskId: task.taskId, entityId: selected.id })
            }}>Remove link</button>
        )}
      </div>
    </li>
  )

  return (
    <section className="mx-auto max-w-lg space-y-4 px-5 py-2" aria-labelledby="open-work-heading">
      {selected
        ? <button type="button" onClick={() => { setChosen(null); setSearch('') }} className="-ml-1 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" /> All names
          </button>
        : <Link to="/capture" className="-ml-1 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Back
          </Link>}
      <h1 id="open-work-heading" className="break-words text-3xl font-semibold tracking-tight text-ink">
        {selected ? <>Open with <bdi>{selected.name}</bdi></> : 'What’s open'}
      </h1>

      {!onDevice && <p className="text-ink-muted">Names are linked only on a device that keeps your tasks.</p>}
      {onDevice && work.isPending && <p role="status" className="text-ink-muted">Loading…</p>}
      {work.isError ? (
        <div role="alert" className="space-y-2">
          <p>Could not read your tasks. This does not mean nothing is open.</p>
          <button className="btn-secondary px-3 py-2" type="button" onClick={() => void work.refetch()}>Retry</button>
        </div>
      ) : work.data && (selected ? (
        <>
          {open.length === 0
            ? <p className="text-ink-muted">Nothing open.</p>
            : <ul aria-label="Open tasks" className="divide-y divide-line">{open.map(item)}</ul>}
        </>
      ) : known.length === 0 ? (
        <p className="text-ink-muted">Names you approve while adding tasks appear here.</p>
      ) : (
        <>
          <input type="search" aria-label="Find a name" placeholder="Person, company or project" dir="auto" value={search}
            onChange={event => setSearch(event.target.value)}
            className="min-h-11 w-full rounded-xl border border-line bg-card px-3 text-base text-ink" />
          {matches.length === 0 && <p className="text-ink-muted">No saved name matches.</p>}
          <ul aria-label="Names" className="divide-y divide-line">
            {matches.map(entry => {
              const count = outstanding(work.data, entry.id).length
              return (
                <li key={entry.id}>
                  <button type="button" onClick={() => setChosen(entry.id)} className="flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left">
                    <span className="min-w-0">
                      <bdi className="block break-words font-medium text-ink">{entry.name}</bdi>
                      <span dir="auto" className="block break-words text-xs text-ink-muted">{contextKinds[entry.kind]} · {sourceLabel(entry)}</span>
                    </span>
                    <span className="shrink-0 text-sm text-ink-muted">{count} open</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      ))}
      {done && (
        <p role="status" className="flex items-center justify-between gap-3 text-sm text-ink">
          <span className="min-w-0 break-words">Done: <bdi>{done.title}</bdi></span>
          <button type="button" className="min-h-11 font-medium text-accent" disabled={busy}
            onClick={() => complete.mutate({ ...done, completed: false })}>Undo</button>
        </p>
      )}
      {(complete.isError || unlink.isError) && <p role="alert" className="text-state-danger">Could not save that change. Try again.</p>}
    </section>
  )
}
