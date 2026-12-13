import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft } from 'lucide-react'
import { Link } from 'react-router-dom'
import { CAPTURE_HISTORY_DAYS, type CalendarState } from '../lib/captureHistory'
import { deviceCalendarService } from '../lib/deviceCalendar'
import { isNativeIOS } from '../lib/native'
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

/** Everything added lately, and whether the calendar has it. Anything not there can be sent again. */
export default function CaptureHistoryPage() {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<Task | null>(null)
  const history = useQuery({ queryKey: CAPTURE_HISTORY_QUERY_KEY, queryFn: () => taskService.getCaptureHistory(), staleTime: 0 })
  const authorization = useQuery({
    queryKey: ['device-calendar-authorization'],
    queryFn: deviceCalendarService.authorization,
    enabled: isNativeIOS,
    retry: false,
  })
  const schedule = useMutation({
    mutationFn: ({ task, date, time }: ScheduleSelection & { task: Task }) =>
      taskService.updateTask(task.id, { scheduledDate: date, startTime: time || null, calendarRequested: true }),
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
  const waiting = entries.filter((entry) => entry.calendarState === 'waiting').length
  const status = authorization.data?.status
  const needsAccess = isNativeIOS && waiting > 0 && Boolean(status) && status !== 'full_access'

  return (
    <section className="mx-auto max-w-lg space-y-4 px-5 py-2" aria-labelledby="history-heading">
      <Link to="/capture" className="-ml-1 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent">
        <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Back
      </Link>
      <header className="space-y-1">
        <h1 id="history-heading" className="text-3xl font-semibold tracking-tight text-ink">History</h1>
        <p className="text-sm text-ink-muted">What you added in the last {CAPTURE_HISTORY_DAYS} days.</p>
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
        {entries.map((entry) => {
          const details = (
            <>
              <span dir="auto" className="block break-words text-base font-medium text-ink">{entry.title}</span>
              <span className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
                <span>{entry.scheduledDate ? whenLabel({ date: entry.scheduledDate, time: entry.startTime ?? '' }) : 'No day yet'}</span>
                <span className={`text-xs font-medium ${STATE_STYLE[entry.calendarState]}`}>{STATE_TEXT[entry.calendarState]}</span>
              </span>
            </>
          )
          return (
            <li key={entry.id} className="py-3">
              {entry.calendarState === 'in_calendar' ? details : (
                <button type="button" aria-haspopup="dialog" className="flex w-full items-center justify-between gap-3 text-left"
                  onClick={() => { schedule.reset(); setEditing(entry) }}>
                  <span className="min-w-0">{details}</span>
                  <span className="shrink-0 text-sm font-semibold text-accent">Send to calendar</span>
                </button>
              )}
            </li>
          )
        })}
      </ul>

      {editing && (
        <ScheduleSheet task={editing} pending={schedule.isPending} failed={schedule.isError}
          onClose={() => setEditing(null)} onSave={(selection) => schedule.mutate({ task: editing, ...selection })} />
      )}
    </section>
  )
}
