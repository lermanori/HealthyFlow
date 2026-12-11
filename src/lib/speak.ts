import { addDays, format } from 'date-fns'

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
