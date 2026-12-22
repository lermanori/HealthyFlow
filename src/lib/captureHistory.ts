import type { LocalDatabase } from './local/store'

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

export type HistoryState = { calendarState: CalendarState; captureId?: string }

// A source is trustworthy only when both ends of the saved link are unique.
// A damaged link must never hide a task or attach it to the wrong capture.
export function verifiedSources(links: LocalDatabase['captureLinks']) {
  const tasks = new Map<string, number>()
  const rows = new Map<string, number>()
  const rowKey = (link: typeof links[number]) => link.captureId + ':' + link.rowId
  for (const link of links) {
    const key = rowKey(link)
    tasks.set(link.taskId, (tasks.get(link.taskId) ?? 0) + 1)
    rows.set(key, (rows.get(key) ?? 0) + 1)
  }
  return new Map(links.filter(link => tasks.get(link.taskId) === 1 && rows.get(rowKey(link)) === 1)
    .map(link => [link.taskId, link.captureId]))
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
  links: LocalDatabase['captureLinks'] = [],
): Array<T & HistoryState> {
  const sources = verifiedSources(links)
  const since = now.getTime() - CAPTURE_HISTORY_DAYS * 24 * 60 * 60 * 1000
  return tasks
    .filter((task) => task.type === 'task' && Date.parse(task.createdAt) >= since)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map((task) => ({
      ...task,
      captureId: sources.get(task.id),
      calendarState: inCalendar(task) ? 'in_calendar'
        : task.scheduledDate && (task.calendarRequested || task.startTime) ? 'waiting'
        : 'not_sent',
    }))
}

// Input is newest first. Each capture appears where its newest visible task
// would have been, while unlinked tasks keep individual places in the list.
export function groupCaptureHistory<T extends HistoryState>(entries: T[]) {
  type Group = { captureId?: string; entries: T[] }
  const groups: Group[] = []
  const captures = new Map<string, Group>()
  for (const entry of entries) {
    const { captureId } = entry
    const group = captureId && captures.get(captureId)
    if (group) {
      group.entries.push(entry)
    } else {
      const next = { captureId, entries: [entry] }
      groups.push(next)
      if (captureId) captures.set(captureId, next)
    }
  }
  return groups
}
