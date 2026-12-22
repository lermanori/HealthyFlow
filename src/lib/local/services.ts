import { z } from 'zod'
import AuthContracts, { type SessionUser } from '../../../backend/src/auth-contracts'
import type {
  CalendarSource,
  DaySummary,
  DaySummaryItem,
} from '../../../backend/src/day-summary-schema'
import DaySummaryContracts from '../../../backend/src/day-summary-schema'
import TaskContracts, {
  type CapabilityItem,
  type ReminderItem,
} from '../../../backend/src/task-contracts'
import HabitContracts from '../../../backend/src/habit-contracts'
import WorkoutContracts from '../../../backend/src/workout-contracts'
import AchievementContracts from '../../../backend/src/achievement-contracts'
import type { Settings } from '../../../backend/src/settings-schema'
import DaySummaryCore from '../../../backend/src/day-summary-core'
import {
  addLocalHabitProgress,
  buildLocalHabitHistory,
  buildLocalDaySummary,
  completeLocalTask,
  createLocalTask,
  deleteLocalHabitProgress,
  deleteLocalTask,
  localItemsForDay,
  readLocalSettings,
  reorderLocalTasks,
  setLocalHabitOutcome,
  updateLocalHabitProgress,
  updateLocalSettings,
  updateLocalTask,
  type LocalDeleteScope,
  type LocalHabitProgress,
  type LocalTaskInput,
  type LocalTaskUpdates,
} from './day'
import {
  loadLocalDatabase,
  LocalDatabaseSchema,
  LocalStoreError,
  LocalTaskRowSchema,
  mutateLocalDatabase,
  readStoredLocalDatabase,
  replaceLocalDay,
  setLocalDayOwnerEmail,
  type CaptureSource,
  type LocalDatabase,
  type LocalTaskRow,
} from './store'
import {
  addLocalAchievementEntry,
  addLocalWorkoutExercise,
  createLocalAchievement,
  createLocalCalorieEntry,
  createLocalWeightEntry,
  createLocalWorkoutPlan,
  createLocalWorkoutSession,
  localAchievements,
  localCalorieEntries,
  localCalorieItems,
  localWeightEntry,
  localWeightTrend,
  localWorkoutExerciseItems,
  localWorkoutPlans,
  localWorkoutSessions,
  removeLocalAchievement,
  removeLocalAchievementEntry,
  removeLocalCalorieEntry,
  removeLocalWeightEntry,
  removeLocalWorkoutExercise,
  removeLocalWorkoutPlan,
  removeLocalWorkoutSession,
  updateLocalAchievement,
  updateLocalAchievementEntry,
  updateLocalCalorieEntry,
  updateLocalWeightEntry,
  updateLocalWorkoutExercise,
  updateLocalWorkoutPlan,
  updateLocalWorkoutSession,
} from './health'
import { createLocalGoal, listLocalGoals, updateLocalGoal } from './goals'
import { localDayFromExport } from './adopt'
import { captureHistory } from '../captureHistory'

const { CapabilityItemSchema } = TaskContracts
const { SessionUserSchema } = AuthContracts
const { HabitProgressDetailSchema, deriveHabitOutcome } = HabitContracts
const { WorkoutPlanSchema, WorkoutSessionSchema } = WorkoutContracts
const { AchievementEntrySchema } = AchievementContracts
const { DaySummaryCalorieEntrySchema, DaySummaryWeightEntrySchema } = DaySummaryContracts

/**
 * The device answering the same questions the API answers.
 *
 * Everything here returns the shape `src/services/api.ts` already returns, so a
 * Guest's Today, backlog and Habits run through the pages unchanged. Nothing in
 * this file reaches the network, and nothing invents a value it does not hold —
 * a source the device cannot answer throws rather than returning an empty result.
 */

/** Which account's day this device is holding, or null when the day is hosted. */
let dayUserId: string | null = null

/**
 * Which account this device has written a Local day for.
 *
 * Held separately from the document because the axios request interceptor and
 * `AuthContext` both need the answer synchronously, and reading the document is
 * async. Written once when a guest session starts; **Claim never touches it,
 * because Claim never changes the `userId`** — which is what keeps a claimed
 * account reading its own day.
 */
const LOCAL_DAY_OWNER_KEY = 'healthyflow-local-day-owner-v1'

export function rememberLocalDayOwner(userId: string) {
  localStorage.setItem(LOCAL_DAY_OWNER_KEY, userId)
}

/** The owner marker as stored, for diagnostics (#266). Null when absent. */
export function rememberedLocalDayOwner(): string | null {
  return localStorage.getItem(LOCAL_DAY_OWNER_KEY)
}

export function forgetLocalDayOwner() {
  localStorage.removeItem(LOCAL_DAY_OWNER_KEY)
}

/**
 * Whether this device holds the signed-in user's day.
 *
 * True for a Guest, whose day is local by definition even before they write one,
 * and true for an account this device already holds a day for.
 *
 * The second half is not a nicety. The rule used to be "local when the user is a
 * Guest", and a Guest is an account with no email — so the instant Claim set an
 * email the day flipped to the server, where a freshly claimed account has
 * nothing. Claiming would have looked exactly like erasing the day.
 *
 * False for an account this device has never seen: their day is on the server
 * until the download exists, and reading an empty local document would look just
 * as much like loss from the other direction.
 */
export function holdsLocalDay(user: { id: string; email: string | null } | null): boolean {
  if (!user) return false
  if (user.email === null) return true
  return localStorage.getItem(LOCAL_DAY_OWNER_KEY) === user.id
}

/**
 * Point the day at the device, or back at the server. Called from `AuthContext`
 * whenever the signed-in identity changes.
 *
 * The owner's email travels with the id because the document has to record it:
 * without it, a day left on the device by an account that signed out is
 * indistinguishable from a Guest's, and gets reopened as one.
 */
export function setLocalDayUser(userId: string | null, ownerEmail: string | null = null) {
  dayUserId = userId
  setLocalDayOwnerEmail(userId === null ? null : ownerEmail)
}

export function localDayUser(): string | null {
  return dayUserId
}

export const AccountDayRestorationResultSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('existing'), userId: z.string().min(1) }).strict(),
  z.object({ state: z.literal('downloaded'), userId: z.string().min(1) }).strict(),
])
export type AccountDayRestorationResult = z.infer<typeof AccountDayRestorationResultSchema>

export class AccountDayRestorationError extends Error {
  readonly cause: unknown

  constructor(cause: unknown) {
    super('The account day could not be restored on this iPhone.')
    this.name = 'AccountDayRestorationError'
    this.cause = cause
  }
}

/**
 * Restore the Local-day invariant before a verified account session is exposed.
 *
 * A matching persisted document is already the source. Re-select it without an
 * archive request or replacement write: downloading over newer device changes
 * would turn session restoration into data loss. When no document exists, the
 * verified archive is validated and persisted before this function selects it.
 */
export async function restoreAccountDayForSession(input: {
  user: SessionUser
  token: string
  downloadArchive: (token: string) => Promise<Record<string, unknown>>
}): Promise<AccountDayRestorationResult> {
  try {
    const user = SessionUserSchema.parse(input.user)
    if (user.email === null) {
      throw new LocalStoreError('A Guest already owns a Local day and cannot restore an account day.')
    }
    z.string().min(1).parse(input.token)

    const existing = await readStoredLocalDatabase(user.id)
    if (!existing) {
      const archive = await input.downloadArchive(input.token)
      await replaceLocalDay(localDayFromExport(user.id, archive))
    } else if (existing.ownerEmail !== user.email) {
      // Claim keeps the same id and moves no day. A document written before the
      // claim can therefore still say Guest until its next ordinary mutation;
      // the verified account identity is sufficient to correct only that
      // ownership metadata without touching the day's records.
      await replaceLocalDay({ ...existing, ownerEmail: user.email })
    }

    rememberLocalDayOwner(user.id)
    setLocalDayUser(user.id, user.email)
    return AccountDayRestorationResultSchema.parse({
      state: existing ? 'existing' : 'downloaded',
      userId: user.id,
    })
  } catch (cause) {
    setLocalDayUser(null)
    throw cause instanceof AccountDayRestorationError
      ? cause
      : new AccountDayRestorationError(cause)
  }
}

type HabitProgressDetail = z.infer<typeof HabitProgressDetailSchema>
type ConfirmedItem = CapabilityItem | HabitProgressDetail['habit']
type HealthCollection = 'calorieEntries' | 'weightEntries' | 'workoutSessions' | 'workoutPlans' | 'achievementEntries'
type LocalRecord = { id: string; [key: string]: unknown }

const TaskResultSchema = z.looseObject({ item: CapabilityItemSchema })

/** A voice receipt is issued only after the confirmed Task can be read from disk. */
export async function verifyConfirmedTalkTaskOnDevice(result: unknown): Promise<void> {
  const userId = dayUserId
  if (userId === null) throw new LocalStoreError('No Local day is selected for this voice Task.')
  const { item } = TaskResultSchema.parse(result)
  const stored = await readStoredLocalDatabase(userId)
  if (!stored?.tasks.some((task) => task.id === item.id && task.deleted_at === null)) {
    throw new LocalStoreError('The confirmed Task could not be read back from this iPhone.')
  }
}
const HabitResultSchema = z.looseObject({ detail: HabitProgressDetailSchema })
const CalorieResultSchema = z.looseObject({ entry: DaySummaryCalorieEntrySchema })
const CaloriesResultSchema = z.looseObject({ entries: z.array(DaySummaryCalorieEntrySchema) })
const WeightResultSchema = z.looseObject({ entry: DaySummaryWeightEntrySchema })
const WorkoutResultSchema = z.looseObject({ session: WorkoutSessionSchema })
const WorkoutPlanResultSchema = z.looseObject({ plan: WorkoutPlanSchema })
const AchievementResultSchema = z.looseObject({ entry: AchievementEntrySchema })
const DeleteItemArgsSchema = z.looseObject({
  itemId: z.string().min(1),
  deleteScope: z.enum(['instance', 'habit']).default('instance'),
})

const TASK_RESULT_CAPABILITIES = new Set([
  'place_item',
  'schedule_meal',
  'schedule_workout',
  'defer_task',
  'add_task',
  'add_habit',
  'update_item',
  'complete_task',
])

// Work is intentionally still hosted and parked behind its release flag. Those
// confirmations refresh hosted Work queries; there is no Local-day collection
// to mirror them into.
const HOSTED_CONFIRMATION_CAPABILITIES = new Set([
  'add_work_task',
  'create_focus_block',
  'transition_focus_block',
  'complete_work_review',
  'update_work_task',
  'update_project_context',
])

function confirmedTaskRow(
  database: LocalDatabase,
  userId: string,
  item: ConfirmedItem,
  args: Record<string, unknown>,
): { row: LocalTaskRow; previousId: string | null } {
  if (item.category === null) {
    throw new LocalStoreError(`Talk confirmed an Item with no category, so it cannot be saved to this iPhone.`)
  }

  const sameHabitDay = (candidate: LocalTaskRow) => Boolean(
    item.originalHabitId
    && item.scheduledDate
    && candidate.original_habit_id === item.originalHabitId
    && candidate.scheduled_date === item.scheduledDate
  )
  const existing = database.tasks.find((candidate) => candidate.id === item.id || sameHabitDay(candidate))
  const template = item.originalHabitId
    ? database.tasks.find((candidate) => candidate.id === item.originalHabitId)
    : undefined
  const baseline = existing ?? template
  const changedAt = new Date().toISOString()
  const habitInfo = 'habitInfo' in item ? item.habitInfo : null

  const row = LocalTaskRowSchema.parse({
    ...baseline,
    id: item.id,
    user_id: userId,
    title: item.title,
    type: item.type,
    category: item.category,
    start_time: item.startTime,
    location: 'location' in item ? item.location : null,
    duration: item.duration,
    repeat_type: item.repeat ?? 'none',
    completed: item.completed,
    completed_at: item.completed ? existing?.completed_at ?? changedAt : null,
    scheduled_date: item.scheduledDate,
    ...('calendarRequested' in item && item.calendarRequested ? { calendar_requested: true } : {}),
    position: item.position,
    original_habit_id: item.originalHabitId,
    habit_target_value: habitInfo?.target?.value ?? baseline?.habit_target_value ?? null,
    habit_target_unit: habitInfo?.target?.unit ?? baseline?.habit_target_unit ?? null,
    habit_outcome: habitInfo?.outcome ?? baseline?.habit_outcome ?? null,
    rolled_over_from_task_id: 'rolledOverFromTaskId' in item ? item.rolledOverFromTaskId : null,
    original_created_at: 'originalCreatedAt' in item ? item.originalCreatedAt : null,
    google_event_id: 'googleEventId' in item ? item.googleEventId : null,
    synced_to_google: 'syncedToGoogle' in item ? item.syncedToGoogle : false,
    ...(item.type === 'workout' && typeof args.workoutPlanId === 'string'
      ? { workout_plan_id: args.workoutPlanId }
      : {}),
    deleted_at: null,
    created_at: item.createdAt ?? existing?.created_at ?? changedAt,
    updated_at: changedAt,
  })

  return { row, previousId: existing?.id ?? null }
}

function putConfirmedTask(
  database: LocalDatabase,
  userId: string,
  item: ConfirmedItem,
  args: Record<string, unknown>,
) {
  const { row, previousId } = confirmedTaskRow(database, userId, item, args)
  const matches = (candidate: LocalTaskRow) => candidate.id === row.id || candidate.id === previousId
  const found = database.tasks.some(matches)
  return {
    next: {
      ...database,
      tasks: found
        ? database.tasks.map((candidate) => matches(candidate) ? row : candidate)
        : [...database.tasks, row],
      habitProgress: previousId && previousId !== row.id
        ? database.habitProgress.map((entry) => entry.habit_instance_id === previousId
          ? { ...entry, habit_instance_id: row.id }
          : entry)
        : database.habitProgress,
    },
    row,
  }
}

function putConfirmedHabitDetail(
  database: LocalDatabase,
  userId: string,
  detail: HabitProgressDetail,
  capability: 'record_habit_outcome' | 'record_habit_progress',
) {
  const mirrored = putConfirmedTask(database, userId, detail.habit, {})
  const byId = new Map(mirrored.next.habitProgress.map((entry) => [entry.id, entry]))
  for (const entry of detail.entries) {
    byId.set(entry.id, {
      id: entry.id,
      habit_instance_id: mirrored.row.id,
      amount: entry.amount,
      note: entry.note,
      created_at: entry.createdAt,
      updated_at: entry.updatedAt,
    })
  }
  const habitProgress = [...byId.values()]
  const progressTotal = habitProgress
    .filter((entry) => entry.habit_instance_id === mirrored.row.id)
    .reduce((total, entry) => total + entry.amount, 0)
  const outcome = capability === 'record_habit_progress'
    ? deriveHabitOutcome(progressTotal, mirrored.row.habit_target_value)
    : detail.habit.habitInfo.outcome
  const task = { ...mirrored.row, habit_outcome: outcome, completed: outcome === 'completed' }

  return {
    ...mirrored.next,
    tasks: mirrored.next.tasks.map((candidate) => candidate.id === task.id ? task : candidate),
    habitProgress,
  }
}

function withLocalBookkeeping(record: LocalRecord, userId: string): LocalRecord {
  const timestamp = new Date().toISOString()
  return {
    ...record,
    userId,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : timestamp,
    updatedAt: timestamp,
    deletedAt: null,
  }
}

function putHealthRecord(
  database: LocalDatabase,
  collection: HealthCollection,
  record: LocalRecord,
  same: (candidate: LocalRecord) => boolean = candidate => candidate.id === record.id,
): LocalDatabase {
  const rows = database[collection] as unknown as LocalRecord[]
  const found = rows.some(same)
  return {
    ...database,
    [collection]: found
      ? rows.map((candidate) => same(candidate) ? record : candidate)
      : [...rows, record],
  }
}

/**
 * Mirror a server-confirmed Talk mutation into the Local day immediately.
 *
 * Talk confirmation remains server-authorized and idempotent. The returned row
 * is then stored with that same server id, so a later Cloud exchange sees one
 * record rather than a server copy and a client copy. Query invalidation alone
 * cannot do this: on iPhone it only rereads the unchanged device document.
 *
 * Returns false when this account's day is hosted, or for a deliberately hosted
 * Work capability. Every other unknown confirmed mutation throws so a future
 * capability cannot silently reintroduce stale Local-day UI.
 */
export async function applyConfirmedTalkActionToLocalDay(
  action: { capability: string; args: Record<string, unknown> },
  result: unknown,
): Promise<boolean> {
  const userId = dayUserId
  if (userId === null || HOSTED_CONFIRMATION_CAPABILITIES.has(action.capability)) return false

  if (action.capability === 'delete_item') {
    const input = DeleteItemArgsSchema.parse(action.args)
    await deleteLocalTask(userId, input.itemId, input.deleteScope)
    return true
  }

  await mutateLocalDatabase(userId, (database) => {
    let next = database

    if (TASK_RESULT_CAPABILITIES.has(action.capability)) {
      const parsed = TaskResultSchema.parse(result)
      next = putConfirmedTask(database, userId, parsed.item, action.args).next
    } else if (action.capability === 'record_habit_outcome' || action.capability === 'record_habit_progress') {
      const parsed = HabitResultSchema.parse(result)
      next = putConfirmedHabitDetail(database, userId, parsed.detail, action.capability)
    } else if (action.capability === 'add_calorie_entry') {
      const parsed = CalorieResultSchema.parse(result)
      next = putHealthRecord(database, 'calorieEntries', withLocalBookkeeping(parsed.entry, userId))
    } else if (action.capability === 'add_calorie_entries') {
      const parsed = CaloriesResultSchema.parse(result)
      next = parsed.entries.reduce((current, entry) => (
        putHealthRecord(current, 'calorieEntries', withLocalBookkeeping(entry, userId))
      ), database)
    } else if (action.capability === 'add_weight_entry') {
      const parsed = WeightResultSchema.parse(result)
      const entry = withLocalBookkeeping(parsed.entry, userId)
      next = putHealthRecord(database, 'weightEntries', entry, (candidate) => candidate.date === entry.date)
    } else if (action.capability === 'add_workout_session') {
      const parsed = WorkoutResultSchema.parse(result)
      next = putHealthRecord(database, 'workoutSessions', withLocalBookkeeping(parsed.session, userId))
    } else if (action.capability === 'add_workout_plan') {
      const parsed = WorkoutPlanResultSchema.parse(result)
      next = putHealthRecord(database, 'workoutPlans', withLocalBookkeeping(parsed.plan, userId))
    } else if (action.capability === 'add_achievement_entry') {
      const parsed = AchievementResultSchema.parse(result)
      const entry = withLocalBookkeeping(parsed.entry, userId)
      next = putHealthRecord(database, 'achievementEntries', entry, (candidate) => (
        candidate.id === entry.id
        || (candidate.achievementId === entry.achievementId && candidate.date === entry.date)
      ))
    } else {
      throw new LocalStoreError(
        `Talk confirmed ${action.capability}, but this app has no Local-day write for that capability.`,
      )
    }

    const checked = LocalDatabaseSchema.safeParse(next)
    if (!checked.success) {
      throw new LocalStoreError(
        'The confirmed Talk change could not be saved to this iPhone in a shape it can read back.',
        { cause: checked.error, reason: 'unknown_version' },
      )
    }
    return { next: checked.data, result: undefined }
  })
  return true
}

/**
 * Route one service call to the device when the day lives there.
 *
 * The local branch receives the account id it is composing for; the hosted branch
 * is the existing HTTP call, untouched.
 */
export function onDevice<A extends unknown[], R>(
  local: (userId: string, ...args: A) => Promise<R>,
  hosted: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return (...args: A) => {
    const userId = dayUserId
    return userId === null ? hosted(...args) : local(userId, ...args)
  }
}

/** The tasks whose current version the iPhone calendar holds. */
function inDeviceCalendar(database: LocalDatabase, tasks: LocalTaskRow[]) {
  return new Set(database.deviceCalendarLinks.filter((link) =>
    link.status === 'synced' && tasks.some((row) =>
      row.id === link.itemId && (row.updated_at ?? row.created_at) === link.itemUpdatedAt
    )
  ).map((link) => link.itemId))
}

/**
 * A stored row as the REST routes return it.
 *
 * Deliberately the same mapping `POST /tasks` performs, so a page cannot tell
 * which side answered.
 */
function rowToClient(row: LocalTaskRow) {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    category: row.category,
    startTime: row.start_time,
    location: row.location,
    duration: row.duration ?? undefined,
    repeat: row.repeat_type ?? 'none',
    completed: row.completed,
    scheduledDate: row.scheduled_date,
    ...(row.calendar_requested ? { calendarRequested: true as const } : {}),
    createdAt: row.created_at,
    completedAt: row.completed_at ?? undefined,
    overdueNotified: row.overdue_notified,
    rolledOverFromTaskId: row.rolled_over_from_task_id ?? undefined,
    originalCreatedAt: row.original_created_at ?? undefined,
    position: row.position,
    ...(row.original_habit_id ? {
      isHabitInstance: true,
      originalHabitId: row.original_habit_id,
    } : {}),
    ...(row.type === 'habit' ? {
      habitInfo: {
        target: row.habit_target_value == null
          ? null
          : { value: row.habit_target_value, unit: row.habit_target_unit },
        outcome: row.habit_outcome ?? (row.completed ? 'completed' : 'pending'),
        progressTotal: 0,
      },
    } : {}),
  }
}

function itemToClient(item: DaySummaryItem) {
  if (item.category === null) {
    // Every locally-written row carries a category, so this cannot happen without
    // the document having been edited by something else. Saying so beats guessing.
    throw new LocalStoreError(`The Item ${item.id} on this device has no category.`)
  }
  return { ...item, category: item.category, duration: item.duration ?? undefined }
}

/**
 * Attach this device's EventKit bookkeeping to a day's Items (ADR-0020).
 *
 * The links are device-local and deliberately absent from the DaySummary day
 * contract, so they are joined on at the edge rather than carried through the
 * shared schema. An Item with no link gets `null` — meaning EventKit produced no
 * record for it — which a card reads as "no provider ran", not as success.
 */
function withDeviceCalendarLinks<T extends { id: string }>(
  items: T[],
  database: LocalDatabase,
  calendarConnected = true,
): T[] {
  if (database.deviceCalendarLinks.length === 0) return items
  const linkByItem = new Map(database.deviceCalendarLinks.map((link) => [link.itemId, link]))
  return items.map((item) => {
    const link = linkByItem.get(item.id)
    if (!link) return item

    // A `synced` link is a true record of the last write, and stays one — it
    // holds the `eventIdentifier` that lets a reconnect reconcile instead of
    // duplicating. But "the last write succeeded" is a fact about the past, and
    // the badge makes a claim about the present. Those diverge the moment
    // Calendar access is revoked, and `updated_at` never moves again, so the
    // claim would stay frozen at its last truth forever (#273).
    //
    // Reported, not stored: reconnecting restores the accurate badge on the next
    // render with nothing to migrate and no flag to go stale.
    const status = link.status === 'synced' && !calendarConnected ? 'unverified' : link.status
    return { ...item, deviceCalendar: { status, error: link.error } }
  })
}

function progressToClient(progress: LocalHabitProgress) {
  return {
    habit: {
      ...rowToClient(progress.instance),
      habitInfo: {
        target: progress.instance.habit_target_value == null
          ? null
          : { value: progress.instance.habit_target_value, unit: progress.instance.habit_target_unit },
        outcome: progress.outcome,
        progressTotal: progress.total,
      },
    },
    entries: progress.entries.map((entry) => ({
      id: entry.id,
      amount: entry.amount,
      note: entry.note,
      createdAt: entry.created_at,
      updatedAt: entry.updated_at,
    })),
  }
}

export const localServices = {
  getGoals: (userId: string, includeArchived = false) => listLocalGoals(userId, includeArchived),
  createGoal: createLocalGoal,
  updateGoal: updateLocalGoal,

  daySummary: async (
    userId: string,
    date: string,
    calendar?: CalendarSource,
  ): Promise<DaySummary> => {
    const [summary, database] = await Promise.all([
      buildLocalDaySummary(
        userId,
        date,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        undefined,
        calendar,
      ),
      loadLocalDatabase(userId),
    ])
    // Today renders from the day summary, not from getTasks, so the EventKit
    // bookkeeping has to be joined here too or a card has nothing to report.
    return {
      ...summary,
      items: withDeviceCalendarLinks(
        summary.items,
        database,
        summary.calendar.status === 'connected' || summary.calendar.status === 'connected_empty',
      ),
    }
  },

  getTasks: async (userId: string, date?: string) => {
    if (!date) {
      // Every caller passes a day. An undated read would have to mean "everything
      // ever", which no surface asks for and which no server route returns either.
      throw new LocalStoreError('Reading Items from this device needs a date.')
    }
    const [items, database] = await Promise.all([
      localItemsForDay(userId, date),
      loadLocalDatabase(userId),
    ])
    return withDeviceCalendarLinks(items.map(itemToClient), database)
  },

  getCalendarInbox: async (userId: string) => {
    const database = await loadLocalDatabase(userId)
    const tasks = database.tasks.filter((row) => (
      row.type === 'task' && !row.completed && !row.deleted_at && (!row.start_time || row.calendar_requested)
    ))
    const synced = inDeviceCalendar(database, tasks)
    return tasks.filter((row) => !row.calendar_requested || !synced.has(row.id)).map(rowToClient)
  },

  getCaptureHistory: async (userId: string, now = new Date()) => {
    const database = await loadLocalDatabase(userId)
    const tasks = database.tasks.filter((row) => row.user_id === userId && !row.deleted_at)
    const synced = inDeviceCalendar(database, tasks)
    return captureHistory(tasks.map(rowToClient), (task) => synced.has(task.id), now, database.captureLinks)
  },

  getHabitHistory: (userId: string, to: string, days = 30) =>
    buildLocalHabitHistory(userId, { to, days }),

  getReminderItems: async (userId: string, today: string): Promise<ReminderItem[]> => {
    const items = await localItemsForDay(userId, today)
    return items.map((item) => ({
      id: item.id,
      title: item.title,
      startTime: item.startTime,
      completed: item.completed,
      scheduledDate: item.scheduledDate,
      overdueNotified: item.overdueNotified,
    }))
  },

  addTask: async (userId: string, input: LocalTaskInput, capture?: CaptureSource) =>
    rowToClient(await createLocalTask(userId, input, capture)),

  updateTask: async (
    userId: string,
    id: string,
    updates: LocalTaskUpdates,
    editScope?: 'instance' | 'habit',
  ) => rowToClient(await updateLocalTask(userId, id, updates, editScope)),

  completeTask: async (userId: string, id: string) =>
    rowToClient(await completeLocalTask(userId, id)),

  deleteTask: (userId: string, id: string, scope?: LocalDeleteScope) =>
    deleteLocalTask(userId, id, scope),

  reorderTasks: (userId: string, ids: string[]) => reorderLocalTasks(userId, ids),

  /**
   * Undo a materialization that a failed drag transaction left behind.
   *
   * The row is removed outright rather than soft-deleted: it was never a day the
   * user chose, only a side effect of a drag that did not complete.
   */
  rollbackDragMaterialization: (userId: string, id: string, input: { virtualId: string }) =>
    mutateLocalDatabase(userId, (database) => {
      const row = database.tasks.find((candidate) => candidate.id === id)
      if (!row) throw new LocalStoreError(`No Item on this device with id ${id}.`)
      if (row.original_habit_id === null || !input.virtualId.startsWith(`${row.original_habit_id}-`)) {
        throw new LocalStoreError('That row is not the Habit instance the drag materialized.')
      }
      return {
        next: {
          ...database,
          tasks: database.tasks.filter((candidate) => candidate.id !== id),
          habitProgress: database.habitProgress.filter((entry) => entry.habit_instance_id !== id),
        },
        result: undefined,
      }
    }),

  getHabitProgress: async (userId: string, id: string, date?: string) => {
    // Reading progress must not materialize anything, so an untouched Habit day
    // reports the empty record its virtual instance stands for.
    const day = DaySummaryCore.parseHabitInstanceId(id)?.date ?? date
    if (!day) throw new LocalStoreError('Reading a Habit needs the day it belongs to.')
    const items = await localItemsForDay(userId, day)
    const item = items.find((candidate) => candidate.id === id || candidate.originalHabitId === id)
    if (!item || item.type !== 'habit') {
      throw new LocalStoreError(`No Habit on this device with id ${id}.`)
    }
    return {
      habit: itemToClient(item),
      entries: (item.habitInfo?.chunks ?? []).map((chunk) => ({
        id: chunk.id,
        amount: chunk.amount,
        note: chunk.note,
        createdAt: chunk.loggedTime ?? '',
        updatedAt: chunk.loggedTime ?? '',
      })),
    }
  },

  addHabitProgress: async (userId: string, id: string, input: { amount: number; note?: string | null }) =>
    progressToClient(await addLocalHabitProgress(userId, id, input)),

  updateHabitProgress: async (
    userId: string,
    id: string,
    entryId: string,
    input: { amount?: number; note?: string | null; date?: string },
  ) => progressToClient(await updateLocalHabitProgress(userId, id, entryId, input)),

  deleteHabitProgress: async (userId: string, id: string, entryId: string, date?: string) =>
    progressToClient(await deleteLocalHabitProgress(userId, id, entryId, date)),

  setHabitOutcome: async (
    userId: string,
    id: string,
    outcome: 'pending' | 'completed' | 'failed',
    date?: string,
  ) => progressToClient(await setLocalHabitOutcome(userId, id, outcome, date)),

  getSettings: (userId: string): Promise<Settings> => readLocalSettings(userId),

  updateSettings: (userId: string, patch: Partial<Settings>): Promise<Settings> =>
    updateLocalSettings(userId, patch),
}

/**
 * The device holds health records in the client shape, and this is where that is
 * asserted.
 *
 * The document's health schemas pin identity and the dates a day is composed
 * from, and preserve the rest — because the full shapes are interfaces in
 * `src/services/api.ts` that this store must not fork. So the store's static type
 * is deliberately looser than the caller's, and one named assertion at the
 * boundary is more honest than a cast at every call site.
 */
export const asClientShape = <T>(value: Promise<unknown>) => value as Promise<T>

/**
 * Health, answered from the device.
 *
 * Records are stored client-shaped, so these return what they hold. The one
 * method that stays hosted is `generatePlan`: it is an AI call, server-keyed and
 * credit-metered, and `TARGET.md` exempts AI from the offline refusal explicitly.
 */
export const localHealthServices = {
  calorieList: (userId: string, date: string) => localCalorieEntries(userId, date),
  calorieCreate: (userId: string, entry: Record<string, unknown>) => createLocalCalorieEntry(userId, entry),
  calorieUpdate: (userId: string, id: string, patch: Record<string, unknown>) =>
    updateLocalCalorieEntry(userId, id, patch),
  calorieRemove: (userId: string, id: string) => removeLocalCalorieEntry(userId, id),
  calorieItems: (userId: string) => localCalorieItems(userId),

  weightByDate: (userId: string, date: string) => localWeightEntry(userId, date),
  weightRecent: (userId: string, limit?: number) => localWeightTrend(userId, limit),
  weightCreate: (userId: string, entry: Record<string, unknown>) => createLocalWeightEntry(userId, entry),
  weightUpdate: (userId: string, id: string, patch: Record<string, unknown>) =>
    updateLocalWeightEntry(userId, id, patch),
  weightRemove: (userId: string, id: string) => removeLocalWeightEntry(userId, id),

  workoutPlans: (userId: string) => localWorkoutPlans(userId),
  workoutCreatePlan: (userId: string, plan: Record<string, unknown>) => createLocalWorkoutPlan(userId, plan),
  workoutUpdatePlan: (userId: string, id: string, patch: Record<string, unknown>) =>
    updateLocalWorkoutPlan(userId, id, patch),
  workoutRemovePlan: (userId: string, id: string) => removeLocalWorkoutPlan(userId, id),
  workoutList: (userId: string, date?: string) => localWorkoutSessions(userId, date),
  workoutCreate: (userId: string, session: Record<string, unknown>) => createLocalWorkoutSession(userId, session),
  workoutUpdate: (userId: string, id: string, patch: Record<string, unknown>) =>
    updateLocalWorkoutSession(userId, id, patch),
  workoutRemove: (userId: string, id: string) => removeLocalWorkoutSession(userId, id),
  workoutAddExercise: (userId: string, sessionId: string, exercise: Record<string, unknown>) =>
    addLocalWorkoutExercise(userId, sessionId, exercise),
  workoutUpdateExercise: (userId: string, exerciseId: string, patch: Record<string, unknown>) =>
    updateLocalWorkoutExercise(userId, exerciseId, patch),
  workoutRemoveExercise: (userId: string, exerciseId: string) =>
    removeLocalWorkoutExercise(userId, exerciseId),
  workoutItems: (userId: string) => localWorkoutExerciseItems(userId),

  achievementList: (userId: string, options?: { includeArchived?: boolean; entryLimit?: number }) =>
    localAchievements(userId, options),
  achievementCreate: (userId: string, definition: Record<string, unknown>) =>
    createLocalAchievement(userId, definition),
  achievementUpdate: (userId: string, id: string, patch: Record<string, unknown>) =>
    updateLocalAchievement(userId, id, patch),
  achievementRemove: (userId: string, id: string) => removeLocalAchievement(userId, id),
  achievementAddEntry: (userId: string, id: string, entry: Record<string, unknown>) =>
    addLocalAchievementEntry(userId, id, entry),
  achievementUpdateEntry: (userId: string, entryId: string, patch: Record<string, unknown>) =>
    updateLocalAchievementEntry(userId, entryId, patch),
  achievementRemoveEntry: (userId: string, entryId: string) =>
    removeLocalAchievementEntry(userId, entryId),
}
