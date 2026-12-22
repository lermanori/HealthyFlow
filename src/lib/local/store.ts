import { z } from 'zod'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import CaptureContracts from '../../../backend/src/capture-schema'
import TaskContracts from '../../../backend/src/task-contracts'
import GoalContracts from '../../../backend/src/goals-schema'

const { CategorySchema, ItemTypeSchema } = TaskContracts
const { GoalRowSchema } = GoalContracts

/**
 * Where a Guest's day actually lives.
 *
 * Free users' data is not hosted (`TARGET.md`), so the device is the source and
 * the server is not a fallback for it. Two consequences run through this file:
 *
 * 1. **Rows are stored in the server's own snake_case shape.** The same
 *    `composeDayTaskRows` and `itemRowToClient` in the browser-safe day core run
 *    over them, so a day rendered offline and a day rendered online are the same
 *    shape by construction rather than by convention — and Claim, when it lands,
 *    is an upload rather than a translation.
 * 2. **Records are born sync-ready.** Ids are generated on the device and every
 *    record carries `updated_at`. If the server assigned ids at claim time every
 *    local id would change on upload and a later sync would have no stable
 *    identity to reconcile against. This is the single decision that keeps
 *    "backup now, sync later" cheap, and it costs nothing today.
 */

export const LOCAL_DATABASE_VERSION = 6

/**
 * Announced whenever the document changes, so the sync can run shortly after.
 *
 * Dispatched from `mutateLocalDatabase`, the funnel every write already goes
 * through, rather than from the call sites. Identity caching was added at one
 * call site and missed at the others, and signing in then came back as the
 * previous user; a rule at the funnel cannot be forgotten by the next writer.
 */
export const LOCAL_DAY_CHANGED_EVENT = 'healthyflow:local-day-changed'
/**
 * The one document every device used to have, whoever it belonged to.
 *
 * A single fixed name with the owner stamped inside meant two identities on one
 * device were a collision to defend against rather than two files. Kept only so
 * a document written under it can be moved to its owner's name on first read.
 */
export const LEGACY_DOCUMENT_NAME = 'healthyflow-day.json'

/** One document per person. Nothing to collide, so nothing to guard. */
export function documentName(userId: string): string {
  return `healthyflow-day-${userId}.json`
}
const nullableString = z.string().nullable().default(null)
const nullableNumber = z.number().nullable().default(null)

/**
 * One `tasks` row, written down for the first time.
 *
 * Deliberately permissive about extra keys: a row that has been round-tripped
 * through the server carries columns the device never sets, and dropping them on
 * read would quietly lose data. Unknown keys are preserved.
 */
export const LocalTaskRowSchema = z.looseObject({
  id: z.string().min(1),
  user_id: z.string().min(1),
  title: z.string(),
  type: ItemTypeSchema,
  category: CategorySchema,
  start_time: nullableString,
  location: nullableString,
  duration: nullableNumber,
  repeat_type: z.enum(['none', 'daily', 'weekly']).nullable().default('none'),
  completed: z.boolean().default(false),
  completed_at: nullableString,
  scheduled_date: nullableString,
  calendar_requested: z.boolean().optional(),
  position: nullableNumber,
  original_habit_id: nullableString,
  habit_target_value: nullableNumber,
  habit_target_unit: nullableString,
  habit_outcome: z.enum(['pending', 'partial', 'completed', 'failed']).nullable().default(null),
  overdue_notified: z.boolean().default(false),
  rolled_over_from_task_id: nullableString,
  original_created_at: nullableString,
  deleted_at: nullableString,
  created_at: z.string(),
  // Optional because the server's `tasks` table has no such column: it is device
  // bookkeeping, kept so records are born sync-ready. Requiring it meant 110 real
  // rows downloaded from an account could be written and never read back.
  updated_at: z.string().optional(),
})
export type LocalTaskRow = z.infer<typeof LocalTaskRowSchema>

/**
 * One Item's link to an EventKit event on this physical iPhone.
 *
 * This is deliberately outside the Item row and outside `SYNC_COLLECTIONS`:
 * EventKit identifiers have meaning only on the device that issued them and
 * must never travel through Cloud to another phone or the backend.
 */
export const DeviceCalendarLinkSchema = z.object({
  itemId: z.string().min(1),
  eventIdentifier: z.string().min(1).nullable(),
  // `conflict` means both sides changed and the order could not be established,
  // so neither was applied (#267, ADR-0020).
  status: z.enum(['synced', 'failed', 'conflict']),
  error: z.string().min(1).nullable(),
  itemUpdatedAt: z.string().min(1),
  /**
   * EventKit's `lastModifiedDate` as of the last reconciliation.
   *
   * Distinct from `updatedAt`, which is when *we* reconciled. Conflating the two
   * made every pass believe the device had changed, so reconciliation rewrote the
   * day forever. Null means no baseline has been recorded yet.
   */
  eventModifiedAt: z.string().nullable().default(null),
  updatedAt: z.string().min(1),
}).strict()
export type DeviceCalendarLink = z.infer<typeof DeviceCalendarLinkSchema>

/** One `habit_progress_entries` row, keyed to the Habit instance it measures. */
export const LocalHabitProgressRowSchema = z.looseObject({
  id: z.string().min(1),
  habit_instance_id: z.string().min(1),
  amount: z.number().positive(),
  note: nullableString,
  created_at: z.string(),
  updated_at: z.string().optional(),
})
export type LocalHabitProgressRow = z.infer<typeof LocalHabitProgressRowSchema>

/**
 * Health records, stored in the client shape rather than the server's.
 *
 * Items are stored as server rows because `itemRowToClient` and
 * `composeDayTaskRows` consume rows. Health is the other way round: the four
 * health services return client shapes, the day core spreads workout sessions and
 * reads achievement summaries in client shape, and `calorieRowToClient` and
 * `weightRowToClient` were already written to accept either. Each side stores
 * whatever shape its consumers already speak, so no mapping layer exists to get
 * wrong.
 *
 * Deliberately permissive about the fields themselves: these mirror interfaces in
 * `src/services/api.ts` that this file must not fork, so the schema pins identity
 * and the dates a day is composed from, and preserves the rest.
 */
const HealthRecordSchema = z.looseObject({
  id: z.string().min(1),
  userId: z.string().min(1),
})

const DatedHealthRecordSchema = HealthRecordSchema.extend({
  date: z.string().min(1),
})

// Evidence points into the trimmed dictation (UTF-16 offsets). Never copy
// quotes or model explanations into the day, even for very short dictations.
const EvidenceSpan = z.strictObject({ start: z.int().nonnegative(), length: z.int().min(1).max(240) })
const Mention = CaptureContracts.CaptureContextSchema.shape.mentions.element
const Action = CaptureContracts.CaptureContextSchema.shape.actions.element
const Association = z.strictObject({
  entityId: z.uuid(),
  kind: Mention.shape.kind,
  name: Mention.shape.name,
  role: Action.shape.links.element.shape.role,
  corrected: z.boolean(),
  mention: EvidenceSpan,
  evidence: EvidenceSpan,
})
const ConfirmedContext = z.strictObject({
  confirmed: z.literal(true),
  links: z.array(Association).max(30),
  deadline: Action.shape.deadline.unwrap().extend({ evidence: EvidenceSpan }).nullable(),
})

// Drafts may contain an unfinished edit. They cannot pass as confirmed links.
export const ReviewContextSchema = ConfirmedContext.omit({ confirmed: true }).extend({
  // `separate` records the answer "not the one from before", so it is asked once.
  links: z.array(Association.extend({ name: z.string().max(120), separate: z.literal(true).optional() })).max(30),
})

// The owner is the document's userId. Keep these links off Task rows so
// collectDelta never sends capture or review identifiers to the server.
export const CaptureSourceSchema = z.object({
  owner: z.string().min(1),
  captureId: z.uuid(),
  rowId: z.string().trim().min(1),
  context: ConfirmedContext.optional(),
})
export type CaptureSource = z.infer<typeof CaptureSourceSchema>
const CaptureLinkSchema = CaptureSourceSchema.omit({ owner: true }).extend({ taskId: z.uuid() })

/**
 * The whole document.
 *
 * `settings` is stored as the patch the user has actually made rather than a
 * resolved Settings object, so a default that changes in a later release reaches
 * a Guest who never touched that toggle.
 */
export const LocalDatabaseSchema = z.object({
  version: z.literal(LOCAL_DATABASE_VERSION),
  userId: z.string().min(1),
  tasks: z.array(LocalTaskRowSchema).default([]),
  captureLinks: z.array(CaptureLinkSchema).default([]),
  deviceCalendarLinks: z.array(DeviceCalendarLinkSchema).default([]),
  habitProgress: z.array(LocalHabitProgressRowSchema).default([]),
  goals: z.array(GoalRowSchema).default([]),
  settings: z.record(z.string(), z.unknown()).default({}),
  /**
   * The owner's email, or null when the owner is a Guest.
   *
   * The one fact the document could not state about itself, and the reason
   * logging out of an account used to reopen its day as a Guest: with only an id
   * to go on, `adoptLocalDayOwner` had to invent the rest, and `email === null`
   * is what this app means by Guest.
   *
   * Absent means Guest, which is correct for every document written before this
   * field existed — they all belong to Guests. Defaulting the other way would
   * lock real Guests out of the only copy of their day (ADR-0010).
   */
  ownerEmail: z.string().nullable().default(null),
  /**
   * The server's clock at the end of the last successful exchange, or null if
   * there has not been one. Stored beside the day because it is only meaningful
   * against this document — a fresh document has seen nothing.
   *
   * Deliberately the *server's* clock. A device clock decides which of two edits
   * happened later, which is about when a person did something; it must never
   * decide what has already been seen, or a skewed device either misses rows
   * forever or re-sends everything on every exchange.
   */
  /** The server's clock, as of the last exchange. Filters what the server hands back. */
  syncedAt: z.string().nullable().default(null),
  /** This device's clock, as of the last exchange. Filters what this device sends. */
  pushedAt: z.string().nullable().default(null),
  /**
   * When settings last changed. They are stored as a patch object rather than
   * rows, so they carry no per-row timestamp and would otherwise never appear in
   * a delta — they would sync once on a first push and never again.
   */
  settingsUpdatedAt: z.string().nullable().default(null),

  // Health. Food, weight and training are core rather than optional (TARGET.md),
  // so a Guest holds them exactly as they hold their Items.
  calorieEntries: z.array(DatedHealthRecordSchema).default([]),
  calorieItems: z.array(HealthRecordSchema).default([]),
  weightEntries: z.array(DatedHealthRecordSchema).default([]),
  // Sessions and plans carry their exercises inline, as the client shape does —
  // two arrays the server needs as separate tables and a device does not.
  workoutSessions: z.array(DatedHealthRecordSchema).default([]),
  workoutPlans: z.array(HealthRecordSchema).default([]),
  workoutExerciseItems: z.array(HealthRecordSchema).default([]),
  achievementDefinitions: z.array(HealthRecordSchema).default([]),
  achievementEntries: z.array(DatedHealthRecordSchema).default([]),
})
export type LocalDatabase = z.infer<typeof LocalDatabaseSchema>

export function emptyLocalDatabase(userId: string): LocalDatabase {
  return {
    version: LOCAL_DATABASE_VERSION,
    userId,
    tasks: [],
    captureLinks: [],
    deviceCalendarLinks: [],
    habitProgress: [],
    goals: [],
    settings: {},
    ownerEmail: null,
    syncedAt: null,
    pushedAt: null,
    settingsUpdatedAt: null,
    calorieEntries: [],
    calorieItems: [],
    weightEntries: [],
    workoutSessions: [],
    workoutPlans: [],
    workoutExerciseItems: [],
    achievementDefinitions: [],
    achievementEntries: [],
  }
}

/**
 * Reading and writing the document, and nothing else.
 *
 * `read` answers `null` when nothing has ever been written — a first open, which
 * is an empty day and not a failure. Anything that goes wrong while reading
 * throws, because a failed read is never an empty result: silently starting a
 * returning Guest on a blank day would destroy their only copy on the next write.
 */
export type LocalStoreDriver = {
  read: (name: string) => Promise<string | null>
  write: (name: string, contents: string) => Promise<void>
  /** Erase one document. Only ever called for an explicit, user-chosen deletion. */
  remove: (name: string) => Promise<void>
  /** Every day document on this device, by name. */
  list: () => Promise<string[]>
}

const isDayDocument = (name: string) =>
  name === LEGACY_DOCUMENT_NAME || (name.startsWith('healthyflow-day-') && name.endsWith('.json'))

// The Filesystem plugin's code for "no such file or directory".
const NOT_FOUND = 'OS-PLUG-FILE-0008'

/** `createFolder` is for a folder that may not exist yet: it then lists as
 * empty and the first write creates it. Every other failure still throws. */
export function filesystemDriver(
  directory: Directory,
  matches: (name: string) => boolean,
  { files = Filesystem, createFolder = false }: { files?: typeof Filesystem; createFolder?: boolean } = {},
): LocalStoreDriver {
  async function names() {
    try {
      return (await files.readdir({ path: '', directory })).files.map((entry) => entry.name)
    } catch (error) {
      if (createFolder && (error as { code?: unknown } | null)?.code === NOT_FOUND) return []
      throw error
    }
  }
  return {
    read: async (name) => {
      // Existence is checked by listing the directory rather than by catching the
      // read error, so "no document yet" is never confused with "the read broke".
      if (!(await names()).includes(name)) return null
      const file = await files.readFile({
        path: name,
        directory,
        encoding: Encoding.UTF8,
      })
      return typeof file.data === 'string' ? file.data : await file.data.text()
    },
    write: async (name, contents) => {
      await files.writeFile({
        path: name,
        directory,
        encoding: Encoding.UTF8,
        data: contents,
        recursive: createFolder,
      })
    },
    remove: async (name) => {
      if (!(await names()).includes(name)) return
      await files.deleteFile({ path: name, directory })
    },
    list: async () => {
      return (await names()).filter(matches)
    },
  }
}

// Keep the existing day path for installed apps. On iOS Data maps to Documents.
export const capacitorFilesystemDriver = filesystemDriver(Directory.Data, isDayDocument)

/**
 * An in-process driver, for tests and for the day core's own unit coverage.
 *
 * Seeds whatever it is given under the legacy name, so a test that hands it one
 * document exercises the same move onto a per-owner name a real device performs.
 */
export function memoryDriver(initial: string | null = null): LocalStoreDriver & { contents: string | null } {
  const files = new Map<string, string>()
  if (initial !== null) files.set(LEGACY_DOCUMENT_NAME, initial)
  return {
    get contents() {
      const stored = [...files.values()]
      return stored.length === 1 ? stored[0] : null
    },
    set contents(value: string | null) {
      files.clear()
      if (value !== null) files.set(LEGACY_DOCUMENT_NAME, value)
    },
    read: async (name: string) => files.get(name) ?? null,
    write: async (name: string, contents: string) => { files.set(name, contents) },
    remove: async (name: string) => { files.delete(name) },
    list: async () => [...files.keys()],
  }
}

let driver: LocalStoreDriver = capacitorFilesystemDriver
let loaded: LocalDatabase | null = null
let dayOwnerEmail: string | null = null

/**
 * Tell the store who the signed-in owner is, so every write can record it.
 *
 * Set from `adoptUser` by way of `setLocalDayUser` — the funnel the identity
 * already flows through. A rule added at one call site and missed at the others
 * is how this codebase came back as the previous user once already.
 */
export function setLocalDayOwnerEmail(email: string | null) {
  dayOwnerEmail = email
}

/**
 * Point the store at a different driver, discarding anything already loaded.
 *
 * The whole document is held in memory once loaded: composing a day reads seven
 * days of Items, and re-reading the file seven times to answer one question would
 * be absurd. Writes go through to the driver immediately.
 */
export function setLocalStoreDriver(next: LocalStoreDriver) {
  driver = next
  loaded = null
}

export function resetLocalStore() {
  loaded = null
}

/**
 * Whether this device is holding a day.
 *
 * Used to tell an orphaned Guest apart from a first-time visitor: if a session
 * cannot be restored while a document is still sitting here, someone's day is
 * stranded and the app has to say so rather than bounce them to a sign-in screen
 * they have no way to pass (ADR-0010).
 */
/**
 * Who a stored day belongs to: an id, and whether that owner is a Guest.
 */
export type LocalDayIdentity = { id: string; ownerEmail: string | null }

/**
 * Whether this day may be opened with no session at all.
 *
 * True only for a Guest. A Guest has nothing to sign in with, so a login screen
 * is a dead end and their day has to open on the strength of the document alone
 * (ADR-0010). An account holder has credentials, so refusing costs them one
 * sign-in — and not refusing means logging out never actually closes anything.
 */
export function opensWithoutSession(identity: LocalDayIdentity | null): boolean {
  return identity !== null && identity.ownerEmail === null
}

/**
 * What can be done about a day this device holds that the session cannot open.
 *
 * The two cases are not alike, and treating them alike is how the stranded-day
 * screen came to offer permanent erasure as the only way out. A Guest's day
 * genuinely has no key but its own session, so starting fresh is the only move.
 * An account's day is reachable — signing in as that account opens it — so
 * erasing it would destroy something recoverable.
 */
export function heldDayRecovery(identity: LocalDayIdentity | null):
  | { kind: 'none' }
  | { kind: 'sign_in'; email: string }
  | { kind: 'start_fresh' } {
  if (!identity) return { kind: 'none' }
  if (identity.ownerEmail !== null) return { kind: 'sign_in', email: identity.ownerEmail }
  return { kind: 'start_fresh' }
}

/**
 * Whose day this device is holding, read from the document itself.
 *
 * The one read that does not need to be told the answer first. A session token is
 * how the *server* knows who someone is; the day is already here, and it says who
 * it belongs to. That is what lets the app open a Guest's day with no token, no
 * network, and no login screen — the screen whose only action for a Guest is the
 * one that strands the day sitting under it.
 *
 * Returns null when there is no document, or when there is one this version
 * cannot read — an unreadable document is not an identity to guess at.
 */
export async function readLocalDayIdentity(): Promise<LocalDayIdentity | null> {
  const held: LocalDayIdentity[] = []
  for (const name of await driver.list()) {
    const identity = await identityOfDocument(name)
    // A Guest's day answers first wherever one is here: it is the only one that
    // can be opened with no session, and leaving it unopened strands it.
    if (identity?.ownerEmail === null) return identity
    if (identity) held.push(identity)
  }
  return held[0] ?? null
}

async function identityOfDocument(name: string): Promise<LocalDayIdentity | null> {
  const contents = await driver.read(name)
  if (contents === null) return null
  try {
    const parsed = JSON.parse(contents) as { userId?: unknown; ownerEmail?: unknown }
    if (typeof parsed.userId !== 'string' || !parsed.userId) return null
    return {
      id: parsed.userId,
      ownerEmail: typeof parsed.ownerEmail === 'string' ? parsed.ownerEmail : null,
    }
  } catch {
    return null
  }
}

/** Whether a document written before there was one per person is still here. */
export async function legacyDocumentExists(): Promise<boolean> {
  return (await driver.read(LEGACY_DOCUMENT_NAME)) !== null
}

/**
 * Erase the day on this device.
 *
 * Only for a deletion the user asked for by name. A Guest's day exists in one
 * place, so nothing else may reach this — not a failed read, not a session that
 * could not be restored, not a sign-out.
 */
export async function clearLocalDay(userId?: string | null): Promise<void> {
  // Defaults to whoever's day is currently open, which is what "erase the day on
  // this device" means from inside a session. The stranded screen has no session
  // and passes nothing, and there the blocker is the legacy document below.
  const owner = userId ?? loaded?.userId ?? null
  if (owner) await driver.remove(documentName(owner))
  // The legacy document goes too. It is at most one file, both callers mean "get
  // rid of what is on this iPhone", and an account only gets this far if that
  // document is theirs — anyone else's would have refused to load.
  await driver.remove(LEGACY_DOCUMENT_NAME)
  loaded = null
}

/**
 * Read this person's persisted Local day without inventing an empty one.
 *
 * Session restoration needs to distinguish "this account already has a day on
 * this iPhone" from "download its day before opening". `loadLocalDatabase`
 * deliberately erases that distinction for ordinary first writes, so the
 * identity boundary uses this explicit read instead.
 */
export async function readStoredLocalDatabase(userId: string): Promise<LocalDatabase | null> {
  const own = await driver.read(documentName(userId))
  const contents = own ?? await driver.read(LEGACY_DOCUMENT_NAME)
  if (contents === null) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(contents)
  } catch (cause) {
    throw new LocalStoreError('The day stored on this device could not be read.', {
      cause,
      reason: 'unreadable',
    })
  }

  const result = LocalDatabaseSchema.safeParse(upgraded(parsed))
  if (!result.success) {
    throw new LocalStoreError('The day stored on this device is not in a shape this version understands.', {
      cause: result.error,
      reason: 'unknown_version',
    })
  }
  if (result.data.userId !== userId) {
    // The document belongs to someone else. Overwriting it would destroy a day
    // that is the only copy of itself, so this stops rather than guesses.
    throw new LocalStoreError(
      'The day on this iPhone was saved by a different session, which cannot be reopened.',
      { reason: 'owner_mismatch' },
    )
  }

  if (own === null) await moveOntoItsOwnersName(result.data)

  loaded = result.data
  return loaded
}

export async function loadLocalDatabase(userId: string): Promise<LocalDatabase> {
  if (loaded && loaded.userId === userId) return loaded

  const stored = await readStoredLocalDatabase(userId)
  if (stored) return stored

  loaded = emptyLocalDatabase(userId)
  return loaded
}

/**
 * Move a document written under the old shared name onto its owner's own name.
 *
 * Written, read back, and only then is the original removed. A write that
 * succeeds and cannot be read back destroys access to a day while reporting that
 * it saved one, and deleting the original first is exactly how that happens.
 */
async function moveOntoItsOwnersName(database: LocalDatabase): Promise<void> {
  const name = documentName(database.userId)
  await driver.write(name, JSON.stringify(database))

  const readBack = await driver.read(name)
  if (readBack === null || !readsBackAsADay(readBack)) {
    throw new LocalStoreError(
      'That day could not be moved to this iPhone in a shape it can read back.',
      { reason: 'unknown_version' },
    )
  }
  await driver.remove(LEGACY_DOCUMENT_NAME)
}

function readsBackAsADay(contents: string): boolean {
  try {
    return LocalDatabaseSchema.safeParse(JSON.parse(contents)).success
  } catch {
    return false
  }
}

/**
 * Bring an older document up to the current version.
 *
 * Version 1 held Items, Habit progress and settings; version 2 adds health;
 * version 3 adds Goals. Older documents are current documents with those newer
 * collections empty, so the schemas' defaults plus the version stamp are the
 * complete upgrade. Anything unknown still throws rather than being read as an
 * empty day.
 */
function legacyAssistantDirections(document: Record<string, unknown>): string[] {
  const settings = document.settings
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return []
  const assistantProfile = (settings as Record<string, unknown>).assistantProfile
  if (!assistantProfile || typeof assistantProfile !== 'object' || Array.isArray(assistantProfile)) return []
  const profile = assistantProfile as Record<string, unknown>
  const values = [profile.priorities, profile.constraints]
    .flatMap(value => Array.isArray(value) ? value : [])
    .filter((value): value is string => typeof value === 'string')
    .map(value => value.trim())
    .filter(value => value.length > 0 && value.length <= 500)
  return [...new Set(values)]
}

function migrationUuid(seed: string): string {
  const hashPart = (suffix: number) => {
    let hash = (0x811c9dc5 ^ suffix) >>> 0
    for (const character of `${seed}:${suffix}`) {
      hash ^= character.charCodeAt(0)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return hash.toString(16).padStart(8, '0')
  }
  const hex = [0, 1, 2, 3].map(hashPart).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`
}

function withoutLegacyAssistantDirection(settings: unknown) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings
  const record = settings as Record<string, unknown>
  const assistantProfile = record.assistantProfile
  if (!assistantProfile || typeof assistantProfile !== 'object' || Array.isArray(assistantProfile)) return settings
  const { priorities: _priorities, constraints: _constraints, ...profile } = assistantProfile as Record<string, unknown>
  return { ...record, assistantProfile: profile }
}

export function migrateLegacyAssistantDirection(
  userId: string,
  settings: unknown,
  existingGoals: LocalDatabase['goals'] = [],
  migratedAt = new Date().toISOString(),
) {
  const document = { userId, settings }
  const existingStatements = new Set(existingGoals.map(goal => goal.statement))
  const migratedGoals = legacyAssistantDirections(document)
    .filter(statement => !existingStatements.has(statement))
    .map((statement, index) => ({
      id: migrationUuid(`${userId}:${index}:${statement}`),
      user_id: userId,
      module: 'whole_day' as const,
      statement,
      context: '',
      created_at: migratedAt,
      updated_at: migratedAt,
      deleted_at: null,
    }))
  return {
    settings: withoutLegacyAssistantDirection(settings) as Record<string, unknown>,
    goals: [...existingGoals, ...migratedGoals],
  }
}

function upgraded(parsed: unknown): unknown {
  if (typeof parsed !== 'object' || parsed === null) return parsed
  const document = parsed as Record<string, unknown>
  if (document.version === 1 || document.version === 2) {
    const owner = typeof document.userId === 'string' ? document.userId : ''
    const migrated = migrateLegacyAssistantDirection(owner, document.settings)
    return {
      ...document,
      version: LOCAL_DATABASE_VERSION,
      goals: migrated.goals,
      settings: migrated.settings,
    }
  }
  if (document.version === 3) {
    const goals = Array.isArray(document.goals)
      ? document.goals.map((goal) => (
          goal && typeof goal === 'object' && !Array.isArray(goal)
            ? { ...goal, context: typeof (goal as Record<string, unknown>).context === 'string' ? (goal as Record<string, unknown>).context : '' }
            : goal
        ))
      : document.goals
    return { ...document, version: LOCAL_DATABASE_VERSION, goals }
  }
  if (document.version === 4) {
    return { ...document, version: LOCAL_DATABASE_VERSION, deviceCalendarLinks: [] }
  }
  if (document.version === 5) {
    return { ...document, version: LOCAL_DATABASE_VERSION, captureLinks: [] }
  }
  return parsed
}

/**
 * Replace the whole document with one belonging to a different account.
 *
 * The only writer that may change a document's owner. Everything else refuses a
 * mismatch, because a document that quietly changed hands would mean someone's
 * day was overwritten without being asked. Signing in *is* the asking.
 */
export async function replaceLocalDay(
  database: LocalDatabase,
  abandoning?: string | null,
): Promise<void> {
  // Validated before it is written, and this is the write that most needs it: it
  // is the only one carrying records this device did not create. A document that
  // is written successfully and cannot be read back is the worst failure
  // available — it destroys access to a day while reporting that it saved one.
  // That is exactly what signing in did.
  const checked = LocalDatabaseSchema.safeParse(database)
  if (!checked.success) {
    throw new LocalStoreError(
      'That day could not be saved to this iPhone in a shape it can read back.',
      { cause: checked.error, reason: 'unknown_version' },
    )
  }
  await driver.write(documentName(checked.data.userId), JSON.stringify(checked.data))
  loaded = checked.data

  // The identity being left behind is retired only once the new day is safely
  // stored. With a document per person the old one is no longer overwritten, and
  // a Guest's day is the one a no-token launch prefers — so leaving it here would
  // bring the device back as the guest the person just signed out of.
  if (abandoning && abandoning !== checked.data.userId) {
    await driver.remove(documentName(abandoning))
  }
}

/**
 * Why a local read failed, when the caller can do something about it.
 *
 * `owner_mismatch` is the one worth naming: the document belongs to a session
 * this device can no longer produce, so retrying will never work and the person
 * needs a way out rather than a wall.
 */
export type LocalStoreErrorReason = 'unreadable' | 'unknown_version' | 'owner_mismatch' | 'missing'

export class LocalStoreError extends Error {
  readonly cause?: unknown
  readonly reason: LocalStoreErrorReason
  constructor(message: string, options?: { cause?: unknown; reason?: LocalStoreErrorReason }) {
    super(message)
    this.name = 'LocalStoreError'
    this.cause = options?.cause
    this.reason = options?.reason ?? 'missing'
  }
}

/** Whether this error is the stranded-day one, which retrying cannot fix. */
export function isStrandedLocalDay(error: unknown): boolean {
  return error instanceof LocalStoreError && error.reason === 'owner_mismatch'
}

// Each mutation replaces the entire file. Serialize the read AND write so a
// simultaneous Add or calendar reconciliation cannot commit an older snapshot.
let pendingWrite = Promise.resolve()

/**
 * Apply a change and persist it.
 *
 * The in-memory copy is only advanced once the write has succeeded, so a failed
 * write leaves the app reading what is actually on disk rather than a change that
 * exists nowhere.
 */
export async function mutateLocalDatabase<T>(
  userId: string,
  change: (database: LocalDatabase) => { next: LocalDatabase; result: T },
): Promise<T> {
  const ownerEmail = dayOwnerEmail
  const write = pendingWrite.then(async () => {
    const current = await loadLocalDatabase(userId)
    const { next, result } = change(current)
    if (next === current) return result

    // Never erase a recorded owner or stamp a queued write with a later session.
    const stamped = ownerEmail === null ? next : { ...next, ownerEmail }
    try {
      await driver.write(documentName(userId), JSON.stringify(stamped))
    } catch (error) {
      // The file may have landed before the driver lost its acknowledgement.
      loaded = null
      throw error
    }
    loaded = stamped
    announceChange()
    return result
  })
  // Only the queue resumes on failure. The caller still receives the rejection.
  pendingWrite = write.then(() => undefined, () => undefined)
  return write
}

/**
 * Tell anything listening that the day moved.
 *
 * Guarded because this module runs under `tsx --test` in Node as well as in a
 * WKWebView, and there is no `window` there. A store that could only be used in a
 * browser would take the Local day's whole test suite with it.
 */
function announceChange() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(LOCAL_DAY_CHANGED_EVENT))
}

/**
 * A client-generated identifier.
 *
 * `crypto.randomUUID` needs iOS 15.4, and one of the app target's two build
 * configurations still declares a 15.0 floor, so the fallback derives a v4 UUID
 * from `getRandomValues` rather than from anything weaker.
 */
export function localId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
