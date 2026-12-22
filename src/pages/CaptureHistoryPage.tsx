import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { CAPTURE_HISTORY_DAYS, groupCaptureHistory, type CalendarState } from '../lib/captureHistory'
import { deviceCalendarService } from '../lib/deviceCalendar'
import { isNativeIOS } from '../lib/native'
import { readRememberedSessionUser } from '../lib/session'
import { transcripts, TRANSCRIPTS_CHECKED } from '../lib/local/transcripts'
import { whenLabel } from '../lib/speak'
import {
  CALENDAR_INBOX_QUERY_KEY,
  CAPTURE_HISTORY_QUERY_KEY,
  DAY_SUMMARY_QUERY_KEY,
  taskService,
  type CaptureHistoryEntry,
  type Task,
} from '../services/api'
import { ScheduleSheet, type ScheduleSelection } from './CalendarInboxPage'

const STATE_TEXT: Record<CalendarState, string> = {
  in_calendar: 'In calendar',
  waiting: 'Waiting for calendar',
  not_sent: 'Not in calendar',
}

const STATE_STYLE: Record<CalendarState, string> = {
  in_calendar: 'text-state-success',
  waiting: 'text-state-warning',
  not_sent: 'text-ink-muted',
}

function TaskStatus({ entry }: { entry: CaptureHistoryEntry }) {
  return (
    <span className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
      <span>{entry.scheduledDate ? whenLabel({ date: entry.scheduledDate, time: entry.startTime ?? '' }) : 'No day yet'}</span>
      <span className={`text-xs font-medium ${STATE_STYLE[entry.calendarState]}`}>{STATE_TEXT[entry.calendarState]}</span>
    </span>
  )
}

function TaskSummary({ entry }: { entry: CaptureHistoryEntry }) {
  return (
    <span className="min-w-0">
      <span dir="auto" className="block break-words text-base font-medium text-ink">{entry.title}</span>
      <TaskStatus entry={entry} />
    </span>
  )
}

function TaskButton({ entry, onOpen }: { entry: CaptureHistoryEntry; onOpen: () => void }) {
  return (
    <button type="button" aria-haspopup="dialog" className="flex min-h-11 w-full items-center justify-between gap-2 py-2 text-left" onClick={onOpen}>
      <TaskSummary entry={entry} />
      <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-muted" />
    </button>
  )
}

type Selection = { captureId: string; taskId?: string }

function TranscriptControl({ owner, captureId }: { owner: string; captureId?: string }) {
  const [value, setValue] = useState<string | boolean | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const current = () => readRememberedSessionUser()?.id === owner
    let cancelled = false
    function refresh() {
      setValue(null)
      if (!current() || busy || document.hidden) return
      const result = captureId ? transcripts.read({ owner, captureId }) : transcripts.has(owner)
      void result.then(next => {
        if (!cancelled && current() && !document.hidden) setValue(next)
      }).catch(() => {
        if (!cancelled) setError('Could not check local transcripts.')
      })
    }
    refresh()
    window.addEventListener(TRANSCRIPTS_CHECKED, refresh)
    return () => {
      cancelled = true
      window.removeEventListener(TRANSCRIPTS_CHECKED, refresh)
    }
  }, [owner, captureId, busy])

  async function erase() {
    if (readRememberedSessionUser()?.id !== owner || busy) return
    if (!captureId && !window.confirm('Erase all your saved transcripts on this device? Your tasks will stay.')) return
    setBusy(true)
    setError('')
    try {
      await transcripts.erase(owner, captureId)
      window.dispatchEvent(new Event(TRANSCRIPTS_CHECKED))
    } catch {
      setError('Could not erase transcripts. Try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!value && !error) return null
  return (
    <div className="mt-2 text-sm">
      {typeof value === 'string' && (
        <details className="mt-2 rounded-xl bg-sunken p-3">
          <summary className="cursor-pointer font-medium">Transcript · only on this device</summary>
          <p dir="auto" className="mt-2 whitespace-pre-wrap break-words">{value}</p>
        </details>
      )}
      {error && <p role="alert" className="text-state-danger">{error}</p>}
      <button type="button" className="min-h-11 font-medium text-state-danger" disabled={busy} onClick={() => void erase()}>
        {captureId ? 'Erase transcript' : 'Erase all saved transcripts'}
      </button>
    </div>
  )
}

function HistoryDetails({ owner, captureId, entries, task, onSelect, onSchedule, onClose }: {
  owner: string
  captureId: string
  entries: CaptureHistoryEntry[]
  task?: CaptureHistoryEntry
  onSelect: (entry?: CaptureHistoryEntry) => void
  onSchedule: (entry: CaptureHistoryEntry) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const panel = dialog.current
    panel?.showModal()
    return () => panel?.close()
  }, [])

  return (
    <dialog ref={dialog} aria-labelledby="history-detail-title" onCancel={onClose}
      className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-3xl border border-line bg-card p-5 text-ink shadow-overlay backdrop:bg-black/40">
      <div className="flex items-center justify-between gap-3">
        <h2 id="history-detail-title" dir="auto" className="min-w-0 break-words text-xl font-semibold">{task ? task.title : 'Capture'}</h2>
        <button type="button" aria-label="Close details" onClick={onClose}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-sunken text-ink-muted">
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      {task ? (
        <>
          <TaskStatus entry={task} />
          <p className="my-3 text-sm">{task.completed ? 'Completed' : 'Open'} · Added {addedLabel(task)}</p>
          {task.location && <p dir="auto" className="break-words">{task.location}</p>}
          <button type="button" className="min-h-11 font-semibold text-accent" onClick={() => onSelect()}>View capture</button>
          {task.calendarState !== 'in_calendar' && (
            <button type="button" className="btn-primary mt-2 min-h-11 w-full" onClick={() => onSchedule(task)}>Send to calendar</button>
          )}
        </>
      ) : (
        <>
          <p className="text-sm text-ink-muted">Last added {addedLabel(entries[0])}</p>
          <TranscriptControl owner={owner} captureId={captureId} />
          <ul aria-label="Tasks from this capture" className="mt-2 divide-y divide-line">
            {entries.map(entry => (
              <li key={entry.id}><TaskButton entry={entry} onOpen={() => onSelect(entry)} /></li>
            ))}
          </ul>
        </>
      )}
    </dialog>
  )
}

function addedLabel(entry: CaptureHistoryEntry) {
  return new Date(entry.createdAt).toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** Everything added lately, and whether the calendar has it. Anything not there can be sent again. */
export default function CaptureHistoryPage() {
  const { user } = useAuth()
  return user ? <HistorySession key={user.id} owner={user.id} /> : null
}

function HistorySession({ owner }: { owner: string }) {
  const queryClient = useQueryClient()
  const opened = useLocation().state as (Selection & { owner: string }) | null
  const [selection, setSelection] = useState<Selection | null>(opened?.owner === owner ? opened : null)
  const [editing, setEditing] = useState<Task | null>(null)
  function checkOwner() {
    if (readRememberedSessionUser()?.id !== owner) throw new Error('History session closed')
  }
  const history = useQuery({
    queryKey: [...CAPTURE_HISTORY_QUERY_KEY, owner],
    queryFn: async () => {
      checkOwner()
      const entries = await taskService.getCaptureHistory()
      checkOwner()
      return entries
    },
    staleTime: 0,
  })
  const authorization = useQuery({
    queryKey: ['device-calendar-authorization'],
    queryFn: deviceCalendarService.authorization,
    enabled: isNativeIOS,
    retry: false,
  })
  const schedule = useMutation({
    mutationFn: async ({ task, date, time }: ScheduleSelection & { task: Task }) => {
      checkOwner()
      return taskService.updateTask(task.id, { scheduledDate: date, startTime: time || null, calendarRequested: true })
    },
    onSuccess: () => setEditing(null),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: CALENDAR_INBOX_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: DAY_SUMMARY_QUERY_KEY }),
      ])
    },
  })

  // Calendar access may have been turned on in iPhone Settings meanwhile.
  useEffect(() => {
    if (!isNativeIOS) return
    function refresh(event: Event) {
      if ((event as CustomEvent<{ isActive: boolean }>).detail?.isActive) {
        void queryClient.invalidateQueries({ queryKey: ['device-calendar-authorization'] })
      }
    }
    window.addEventListener('healthyflow:app-state', refresh)
    return () => window.removeEventListener('healthyflow:app-state', refresh)
  }, [queryClient])

  const entries: CaptureHistoryEntry[] = history.data ?? []
  const groups = groupCaptureHistory(entries)
  const selected = selection && groups.find(group => group.captureId === selection.captureId)
  const task = selected?.entries.find(entry => entry.id === selection?.taskId)
  function openSchedule(entry: CaptureHistoryEntry) {
    setSelection(null)
    schedule.reset()
    setEditing(entry)
  }
  const waiting = entries.filter((entry) => entry.calendarState === 'waiting').length
  const status = authorization.data?.status
  const needsAccess = isNativeIOS && waiting > 0 && Boolean(status) && status !== 'full_access'

  return (
    <>
    <section className="mx-auto max-w-lg space-y-4 px-5 py-2" aria-labelledby="history-heading">
      <Link to="/capture" className="-ml-1 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent">
        <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Back
      </Link>
      <header className="space-y-1">
        <h1 id="history-heading" className="text-3xl font-semibold tracking-tight text-ink">History</h1>
        <p className="text-sm text-ink-muted">What you added in the last {CAPTURE_HISTORY_DAYS} days.</p>
        <Link to="/open" className="inline-flex min-h-11 items-center text-sm font-medium text-accent">What’s open by name</Link>
        <TranscriptControl owner={owner} />
      </header>

      {needsAccess && (
        <p className="rounded-2xl border border-accent/40 bg-accent/10 px-4 py-3 text-sm text-ink">
          {waiting === 1 ? 'One task is' : `${waiting} tasks are`} waiting for your calendar.{' '}
          <Link to="/settings" className="font-semibold text-accent underline underline-offset-2">Connect your calendar</Link>{' '}
          and {waiting === 1 ? 'it goes' : 'they go'} in.
        </p>
      )}
      {history.isPending && <p role="status" className="text-ink-muted">Loading…</p>}
      {history.isError && (
        <div role="alert" className="space-y-2">
          <p>Could not load your history.</p>
          <button className="btn-secondary px-3 py-2" type="button" onClick={() => void history.refetch()}>Retry</button>
        </div>
      )}
      {history.isSuccess && entries.length === 0 && <p className="text-ink-muted">Nothing added yet.</p>}

      <ul aria-label="History" className="divide-y divide-line">
        {groups.map(({ captureId, entries: items }) => (
          <li key={captureId ? 'capture-' + captureId : items[0].id} className="py-3">
            {captureId ? (
              <div className="rounded-2xl border border-line bg-card px-3">
                <button type="button" aria-haspopup="dialog" onClick={() => setSelection({ captureId })}
                  className="flex min-h-11 w-full flex-wrap items-center justify-between gap-1 text-sm">
                  <span className="font-semibold text-accent">Capture · {items.length} {items.length === 1 ? 'task' : 'tasks'}</span>
                  <span className="text-xs text-ink-muted">Last added {addedLabel(items[0])}</span>
                </button>
                {items.map(entry => (
                  <div key={entry.id} className="flex items-center gap-2 border-t border-line">
                    <div className="min-w-0 flex-1">
                      <TaskButton entry={entry} onOpen={() => setSelection({ captureId, taskId: entry.id })} />
                    </div>
                    {entry.calendarState !== 'in_calendar' && (
                      <button type="button" aria-haspopup="dialog" aria-label={`Send to calendar: ${entry.title}`}
                        className="min-h-11 w-20 shrink-0 text-sm font-semibold text-accent"
                        onClick={() => openSchedule(entry)}>Send to calendar</button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <LegacyTask entry={items[0]} onSchedule={openSchedule} />
            )}
          </li>
        ))}
      </ul>
    </section>
    {/* Outside the section: its vertical spacing would override the dialogs' margins. */}
    {selection && selected && (!selection.taskId || task) && (
      <HistoryDetails owner={owner} captureId={selection.captureId} key={task?.id ?? selection.captureId} entries={selected.entries} task={task}
        onSelect={entry => setSelection({ captureId: selection.captureId, taskId: entry?.id })}
        onSchedule={openSchedule} onClose={() => setSelection(null)} />
    )}
    {editing && (
      <ScheduleSheet task={editing} pending={schedule.isPending} failed={schedule.isError}
        onClose={() => setEditing(null)} onSave={(selection) => schedule.mutate({ task: editing, ...selection })} />
    )}
    </>
  )
}

function LegacyTask({ entry, onSchedule }: {
  entry: CaptureHistoryEntry
  onSchedule: (entry: CaptureHistoryEntry) => void
}) {
  const details = <TaskSummary entry={entry} />
  return entry.calendarState === 'in_calendar' ? details : (
    <button type="button" aria-haspopup="dialog" className="flex w-full items-center justify-between gap-3 text-left"
      onClick={() => onSchedule(entry)}>
      {details}
      <span className="shrink-0 text-sm font-semibold text-accent">Send to calendar</span>
    </button>
  )
}
