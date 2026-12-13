import { addDays, format, parseISO } from 'date-fns'
import { z } from 'zod'
import type { Task } from '../services/api'

/** One task on the Speak review list. `savedId` is set once HealthyFlow holds it. */
export type SpeakRow = {
  id: string
  title: string
  date: string
  time: string
  category: Task['category']
  duration?: number
  suggested: boolean
  savedId?: string
  error?: string
}

/**
 * Saves every reviewed task, whatever the calendar answers. The calendar is
 * asked first so iOS can show its permission prompt, but a refusal never costs
 * the list: unsent tasks wait in HealthyFlow until the calendar is connected.
 */
export async function saveReviewedTasks<Row extends SpeakRow>(rows: Row[], steps: {
  connectCalendar: () => Promise<boolean>
  save: (row: Row) => Promise<string>
  failed: (error: unknown) => string
}): Promise<{ rows: Row[]; calendarConnected: boolean }> {
  const calendarConnected = await steps.connectCalendar()
  const next: Row[] = []
  for (const row of rows) {
    if (row.savedId) {
      next.push(row)
      continue
    }
    try {
      next.push({ ...row, savedId: await steps.save(row), error: undefined })
    } catch (error) {
      next.push({ ...row, error: steps.failed(error) })
    }
  }
  return { rows: next, calendarConnected }
}

const SpeakRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  date: z.string(),
  time: z.string(),
  category: z.string(),
  duration: z.number().optional(),
  suggested: z.boolean(),
  savedId: z.string().optional(),
  error: z.string().optional(),
})
const SpeakReviewSchema = z.object({ draft: z.string(), rows: z.array(SpeakRowSchema) })
export type SpeakReview = { draft: string; rows: SpeakRow[] }
type ReviewStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const reviewKey = (userId: string) => `healthyflow:speak-review:${userId}`

/** Keeps what was said and the unsaved list on the device, so leaving the screen or a restart loses nothing. */
export function storeSpeakReview(storage: ReviewStorage, userId: string, review: SpeakReview | null) {
  if (review) storage.setItem(reviewKey(userId), JSON.stringify(review))
  else storage.removeItem(reviewKey(userId))
}

export function loadSpeakReview(storage: ReviewStorage, userId: string): SpeakReview | null {
  const stored = storage.getItem(reviewKey(userId))
  if (!stored) return null
  try {
    const parsed = SpeakReviewSchema.safeParse(JSON.parse(stored))
    return parsed.success ? parsed.data as SpeakReview : null
  } catch {
    return null
  }
}

export const SLOT_MINUTES = 30
const DAY_START = 9 * 60
const DAY_END = 18 * 60
export const SLOT_SEARCH_DAYS = 7

export type BusyTime = { start: number; end: number }
export type Slot = { date: string; time: string }

export function clockMinutes(time: string) {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

const clockText = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

export function slotSearchDates(now: Date) {
  return Array.from({ length: SLOT_SEARCH_DAYS }, (_, offset) => format(addDays(now, offset), 'yyyy-MM-dd'))
}

/** The next free half hour in working hours, or null when the read days hold none. */
export function nextFreeSlot(busyByDate: Map<string, BusyTime[]>, now: Date): Slot | null {
  for (const [date, busy] of [...busyByDate].sort(([a], [b]) => a.localeCompare(b))) {
    const earliest = date === format(now, 'yyyy-MM-dd')
      ? Math.max(DAY_START, Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / SLOT_MINUTES) * SLOT_MINUTES)
      : DAY_START
    for (let start = earliest; start + SLOT_MINUTES <= DAY_END; start += SLOT_MINUTES) {
      if (!busy.some((event) => event.start < start + SLOT_MINUTES && event.end > start)) {
        return { date, time: clockText(start) }
      }
    }
  }
  return null
}

/** "Today · 10:00", "Tomorrow · All day", or "Pick a day" when there is none. */
export function whenLabel(row: { date: string; time: string }, now = new Date()) {
  if (!row.date) return 'Pick a day'
  const day = row.date === format(now, 'yyyy-MM-dd') ? 'Today'
    : row.date === format(addDays(now, 1), 'yyyy-MM-dd') ? 'Tomorrow'
    : format(parseISO(row.date), 'EEE, MMM d')
  return `${day} · ${row.time || 'All day'}`
}
