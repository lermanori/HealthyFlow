import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { addDays } from 'date-fns'
import { CalendarDays, CalendarPlus, Clock, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import {
  CALENDAR_INBOX_QUERY_KEY,
  DAY_SUMMARY_QUERY_KEY,
  taskService,
  type Task,
} from '../services/api'
import { localDateKey } from '../utils/reminderCandidates'

export type ScheduleSelection = { date: string; time: string }

function awaitsCalendar(task: Task) {
  return Boolean(task.calendarRequested && task.scheduledDate)
}

export function ScheduleSheet({ task, pending, failed, onClose, onSave }: {
  task: Task
  pending: boolean
  failed: boolean
  onClose: () => void
  onSave: (selection: ScheduleSelection) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const today = localDateKey(new Date())
  const tomorrow = localDateKey(addDays(new Date(), 1))
  const [date, setDate] = useState(awaitsCalendar(task) ? task.scheduledDate : today)
  const [time, setTime] = useState(task.startTime ?? '')
  const [showDate, setShowDate] = useState(date !== today && date !== tomorrow)
  const [showTime, setShowTime] = useState(Boolean(time))

  useLayoutEffect(() => {
    const panel = dialog.current
    panel?.showModal()
    return () => panel?.close()
  }, [])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (date && (!showTime || time)) onSave({ date, time: showTime ? time : '' })
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="schedule-sheet-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !pending) onClose()
      }}
      className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[90dvh] w-full max-w-none overflow-y-auto rounded-t-[1.75rem] border border-line bg-card p-0 text-ink shadow-overlay backdrop:bg-black/40 sm:inset-x-0 sm:m-auto sm:max-w-md sm:rounded-[1.75rem]"
    >
      <form onSubmit={submit} className="space-y-4 px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <div aria-hidden="true" className="mx-auto h-1 w-8 rounded-full bg-line-strong" />
        <div className="flex items-center justify-between gap-3">
          <h2 id="schedule-sheet-title" className="text-xl font-semibold tracking-tight">Schedule task</h2>
          <button type="button" aria-label="Close scheduling sheet" onClick={onClose} disabled={pending}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-sunken text-ink-muted">
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        <p dir="auto" className="break-words rounded-xl bg-sunken px-3 py-2.5 font-medium">{task.title}</p>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Schedule day">
          {[{ label: 'Today', value: today }, { label: 'Tomorrow', value: tomorrow }].map((day) => (
            <button key={day.value} type="button" aria-pressed={!showDate && date === day.value} disabled={pending}
              onClick={() => { setDate(day.value); setShowDate(false) }}
              className="min-h-11 rounded-xl border border-line px-1 text-sm font-medium aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent">
              {day.label}
            </button>
          ))}
          <button type="button" aria-pressed={showDate} disabled={pending} onClick={() => setShowDate(true)}
            className="min-h-11 rounded-xl border border-line px-1 text-sm font-medium aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent">
            Other day
          </button>
        </div>
        {showDate && (
          <label className="block space-y-1 text-sm">
            <span>Day</span>
            <input className="input-field min-h-11 w-full" type="date" value={date} required
              onChange={(event) => setDate(event.target.value)} />
          </label>
        )}
        <div className="flex min-h-11 items-center justify-between gap-2 border-y border-line">
          <span className="flex items-center gap-2 text-sm font-medium">
            <Clock className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            {showTime ? 'Start time' : 'All day'}
          </span>
          <button type="button" disabled={pending} className="min-h-11 px-1 text-sm font-semibold text-accent"
            onClick={() => setShowTime((open) => !open)}>
            {showTime ? 'Use all day' : 'Add time'}
          </button>
        </div>
        {showTime && (
          <input aria-label="Start time" className="input-field min-h-11 w-full" type="time" value={time} required
            onChange={(event) => setTime(event.target.value)} />
        )}
        {(failed || awaitsCalendar(task)) && <Link to="/settings" className="text-sm text-accent underline">Calendar settings</Link>}
        {failed && <p role="alert" className="text-sm text-state-danger">Could not finish saving to the calendar. Check the connection and try again.</p>}
        <button className="btn-primary min-h-11 w-full px-4" type="submit" disabled={pending}>
          {pending ? 'Saving…' : awaitsCalendar(task) ? 'Retry calendar sync' : 'Add to linked calendar'}
        </button>
      </form>
    </dialog>
  )
}

export default function CalendarInboxPage() {
  const queryClient = useQueryClient()
  const [editingTask, setEditingTask] = useState<Task | null>(null)
  const inbox = useQuery({ queryKey: CALENDAR_INBOX_QUERY_KEY, queryFn: taskService.getCalendarInbox })
  const schedule = useMutation({
    mutationFn: ({ task, date, time }: ScheduleSelection & { task: Task }) =>
      taskService.updateTask(task.id, { scheduledDate: date, startTime: time || null, calendarRequested: true }),
    onSuccess: () => setEditingTask(null),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: CALENDAR_INBOX_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: DAY_SUMMARY_QUERY_KEY }),
      ])
    },
  })
  const count = inbox.data?.length

  return (
    <section className="mx-auto max-w-2xl space-y-5 py-2" aria-labelledby="calendar-inbox-heading">
      <header className="space-y-1">
        <h1 id="calendar-inbox-heading" className="text-3xl font-semibold tracking-tight text-ink">To schedule</h1>
        {!!count && <p className="text-sm text-ink-muted">{count} {count === 1 ? 'task' : 'tasks'} waiting</p>}
      </header>
      {inbox.isPending && <p role="status" className="text-ink-muted">Loading tasks…</p>}
      {inbox.isError && (
        <div role="alert" className="space-y-2">
          <p>Could not load tasks.</p>
          <button className="btn-secondary px-3 py-2" type="button" onClick={() => void inbox.refetch()}>Retry</button>
        </div>
      )}
      {count === 0 && (
        <div className="flex items-center gap-3 rounded-2xl border border-line bg-card p-4">
          <CalendarDays className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
          <p className="text-ink-muted">Nothing waiting to be scheduled.</p>
        </div>
      )}
      <ul className="space-y-2">
        {inbox.data?.map((task) => (
          <li key={task.id}>
            <button type="button" aria-haspopup="dialog" className="flex min-h-[4.25rem] w-full items-center justify-between gap-3 rounded-2xl border border-line bg-card px-3 py-2 text-left"
              onClick={() => { schedule.reset(); setEditingTask(task) }}>
              <span className="min-w-0 break-words font-medium text-ink" dir="auto">{task.title}</span>
              <span className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl bg-accent/10 px-2.5 text-sm font-semibold text-accent">
                <CalendarPlus className="h-4 w-4" aria-hidden="true" />
                {awaitsCalendar(task) ? 'Sync pending' : 'Schedule'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {editingTask && (
        <ScheduleSheet task={editingTask} pending={schedule.isPending} failed={schedule.isError}
          onClose={() => setEditingTask(null)} onSave={(selection) => schedule.mutate({ task: editingTask, ...selection })} />
      )}
    </section>
  )
}
