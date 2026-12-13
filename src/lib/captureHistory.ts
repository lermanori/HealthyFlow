/** How far back the Speak history reaches. */
export const CAPTURE_HISTORY_DAYS = 30

export type CalendarState = 'in_calendar' | 'waiting' | 'not_sent'

type HistoryTask = {
  id: string
  type: string
  createdAt: string
  scheduledDate?: string | null
  startTime?: string | null
  calendarRequested?: boolean
}

/**
 * Recent tasks, newest first, each with what the calendar holds of it. A task
 * with a day that was sent or timed, but not confirmed, is still waiting; one
 * the calendar was never asked to hold is not sent.
 */
export function captureHistory<T extends HistoryTask>(
  tasks: T[],
  inCalendar: (task: T) => boolean,
  now: Date,
): Array<T & { calendarState: CalendarState }> {
  const since = now.getTime() - CAPTURE_HISTORY_DAYS * 24 * 60 * 60 * 1000
  return tasks
    .filter((task) => task.type === 'task' && Date.parse(task.createdAt) >= since)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map((task) => ({
      ...task,
      calendarState: inCalendar(task) ? 'in_calendar'
        : task.scheduledDate && (task.calendarRequested || task.startTime) ? 'waiting'
        : 'not_sent',
    }))
}
