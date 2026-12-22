import { addDays, format, parseISO } from 'date-fns'
import { z } from 'zod'
import TaskContracts from '../../backend/src/task-contracts'
import type { CaptureContext } from '../../backend/src/capture-schema'
import { localId, ReviewContextSchema, type CaptureSource } from './local/store'

export type ReviewContext = z.infer<typeof ReviewContextSchema>

/** Called after captureReplySchema has verified the quotes and indices.
 * Only a shared mention in this reply can share an ID, never a matching name. */
export function reviewContexts(context: CaptureContext, dictation: string): ReviewContext[] {
  const ids = context.mentions.map(() => localId())
  const span = (quote: string, start = dictation.indexOf(quote)) => ({ start, length: quote.length })
  // Two people can share a name. The action's quote tells them apart, and
  // two mentions never claim the same place while another occurrence is free.
  const taken = new Set<number>()
  const mentions = context.mentions.map(({ evidence: name }, index) => {
    const clause = context.actions.flatMap(action => action.links)
      .find(link => link.mentionIndex === index && link.evidence.includes(name))?.evidence ?? name
    let start = dictation.indexOf(clause) + clause.indexOf(name)
    if (taken.has(start)) {
      start = 0
      while (taken.has(dictation.indexOf(name, start))) start = dictation.indexOf(name, start) + 1
      start = dictation.indexOf(name, start)
      if (start < 0) start = dictation.indexOf(name)
    }
    taken.add(start)
    return span(name, start)
  })
  const linkSpan = (quote: string, mentionIndex: number) => {
    const offset = quote.indexOf(context.mentions[mentionIndex].evidence)
    const start = mentions[mentionIndex].start - offset
    return offset >= 0 && start >= 0 && dictation.startsWith(quote, start) ? span(quote, start) : span(quote)
  }
  return context.actions.map(({ links, deadline }) => ({
    links: links.map(({ mentionIndex, role, evidence }) => {
      const mention = context.mentions[mentionIndex]
      return {
        entityId: ids[mentionIndex], kind: mention.kind, name: mention.name, role,
        corrected: false, mention: mentions[mentionIndex], evidence: linkSpan(evidence, mentionIndex),
      }
    }),
    deadline: deadline && { ...deadline, evidence: span(deadline.evidence) },
  }))
}

export function confirmedContext(context?: ReviewContext): CaptureSource['context'] {
  if (!context) return
  const links = context.links.filter(link => link.name.trim()).map(({ separate: _asked, ...link }) => link)
  if (!links.length && !context.deadline) return
  return { confirmed: true, links, deadline: context.deadline }
}

/** The answer to "is this the one from before?". It holds for every task in the
 * review that shares the mention; a link renamed on one task has its own ID. */
export function resolveContext(rows: SpeakRow[], entityId: string, knownId: string | null): SpeakRow[] {
  const next = knownId ?? localId()
  return rows.map(row => !row.context || row.savedId ? row : {
    ...row,
    context: {
      ...row.context,
      links: row.context.links.map(({ separate: _asked, ...link }) => link.entityId !== entityId
        ? (_asked ? { ...link, separate: _asked } : link)
        : { ...link, entityId: next, ...(knownId ? {} : { separate: true as const }) }),
    },
  })
}

/** One task on the Speak review list. `savedId` is set once HealthyFlow holds it. */
export type SpeakRow = z.infer<typeof SpeakRowSchema>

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
  id: z.string().trim().min(1),
  title: z.string(),
  date: z.union([z.literal(''), z.iso.date()]),
  time: z.union([z.literal(''), z.iso.time({ precision: -1 })]),
  category: TaskContracts.CategorySchema,
  duration: z.number().optional(),
  suggested: z.boolean(),
  context: ReviewContextSchema.optional(),
  savedId: z.string().trim().min(1).optional(),
  error: z.string().optional(),
})
// Identity-free drafts predate context. Never transfer links from one into
// the account named only by a storage key.
const LegacyReviewSchema = z.strictObject({
  draft: z.string(), rows: z.array(SpeakRowSchema.omit({ context: true })),
})
const SpeakReviewSchema = LegacyReviewSchema.extend({
  rows: z.array(SpeakRowSchema),
  captureId: z.uuid(),
  owner: z.string().min(1),
  timezone: z.string().min(1).refine((timeZone) => {
    try {
      new Intl.DateTimeFormat(undefined, { timeZone })
      return true
    } catch {
      return false
    }
  }),
}).refine(({ rows }) => new Set(rows.map(row => row.id)).size === rows.length)
export type SpeakReview = z.infer<typeof SpeakReviewSchema>

export function newSpeakCapture(owner: string) {
  return { owner, captureId: localId(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }
}

type ReviewStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const reviewKey = (userId: string) => `healthyflow:speak-review:${userId}`

/** Keeps what was said and the unsaved list on the device, so leaving the screen or a restart loses nothing. */
export function storeSpeakReview(storage: ReviewStorage, userId: string, review: SpeakReview | null) {
  if (review && review.owner !== userId) throw new Error('Review belongs to another account')
  if (review) storage.setItem(reviewKey(userId), JSON.stringify(review))
  else storage.removeItem(reviewKey(userId))
}

export function loadSpeakReview(storage: ReviewStorage, userId: string): SpeakReview | null {
  const stored = storage.getItem(reviewKey(userId))
  if (!stored) return null
  let value: unknown
  try {
    value = JSON.parse(stored)
  } catch {
    return null
  }
  const parsed = SpeakReviewSchema.safeParse(value)
  if (parsed.success) return parsed.data.owner === userId ? parsed.data : null

  // Only unversioned drafts without identity fields may inherit the storage key's owner.
  const legacy = LegacyReviewSchema.safeParse(value)
  if (!legacy.success) return null
  const upgraded = {
    ...legacy.data,
    ...newSpeakCapture(userId),
    rows: legacy.data.rows.map(row => ({ ...row, id: localId() })),
  }
  storeSpeakReview(storage, userId, upgraded)
  return upgraded
}

/** A Guest signing in takes their draft along, or leaves it erased with the
 * day they discarded. The account's own draft always wins. */
export function adoptSpeakReview(storage: ReviewStorage, from: string, to: string, keep: boolean) {
  if (from === to) return
  const review = keep && !storage.getItem(reviewKey(to)) ? loadSpeakReview(storage, from) : null
  if (review) storeSpeakReview(storage, to, { ...review, owner: to })
  storeSpeakReview(storage, from, null)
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
