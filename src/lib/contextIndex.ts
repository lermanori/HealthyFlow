import { verifiedSources } from './captureHistory'
import type { LocalDatabase } from './local/store'

type Approved = NonNullable<LocalDatabase['captureLinks'][number]['context']>
export type ContextKind = Approved['links'][number]['kind']
export type ContextSource = { taskId: string; title: string; createdAt: string }
export type KnownContext = {
  id: string
  kind: ContextKind
  /** The latest approved name. `aliases` holds every approved name, this one included. */
  name: string
  aliases: string[]
  /** The latest task it was approved on, and what else that task named. */
  source: ContextSource
  alongside: string[]
}

const sourceOf = (task: LocalDatabase['tasks'][number]): ContextSource =>
  ({ taskId: task.id, title: task.title, createdAt: task.created_at })

/** Every task with approved context that still exists, newest first. */
function approvedTasks(database: LocalDatabase) {
  const sources = verifiedSources(database.captureLinks)
  const tasks = new Map(database.tasks
    .filter(task => task.user_id === database.userId && task.type === 'task' && !task.deleted_at)
    .map(task => [task.id, task]))
  return database.captureLinks.flatMap(({ taskId, captureId, context }) => {
    const task = tasks.get(taskId)
    return task && context && sources.get(taskId) === captureId ? [{ task, context, captureId }] : []
  }).sort((a, b) => Date.parse(b.task.created_at) - Date.parse(a.task.created_at))
}

/** Built on the device, from one owner's approved links only. */
export function knownContexts(database: LocalDatabase): KnownContext[] {
  const known = new Map<string, KnownContext>()
  for (const { task, context } of approvedTasks(database)) {
    for (const { entityId, kind, name } of context.links) {
      const entry = known.get(entityId)
      if (!entry) {
        known.set(entityId, {
          id: entityId, kind, name, aliases: [name],
          source: sourceOf(task),
          alongside: [...new Set(context.links.filter(link => link.entityId !== entityId).map(link => link.name))],
        })
      } else if (!entry.aliases.includes(name)) entry.aliases.push(name)
    }
  }
  return [...known.values()]
}

const words = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** The same name, or one that only adds words: "Yossi" and "Yossi Cohen". */
export function sameName(a: string, b: string) {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length)
  return short.length > 0 && short.every(word => long.includes(word))
}

/** A shared name is a reason to ask, never a reason to connect. */
export function contextMatches(known: KnownContext[], link: { kind: ContextKind; name: string }) {
  return known.filter(entry => entry.kind === link.kind && entry.aliases.some(alias => sameName(alias, link.name)))
}

export type OpenItem = ContextSource & {
  captureId: string
  /** Null when the task names the context itself. */
  via: { project: string; source: ContextSource } | null
}
/**
 * Open tasks that name a context, then open tasks that reach it through a
 * project approved beside it. Only a project carries work across: two companies
 * sharing a contact are not each other's business.
 */
export function outstanding(database: LocalDatabase, id: string): OpenItem[] {
  const approved = approvedTasks(database)
  const has = (context: Approved, entityId: string) => context.links.some(link => link.entityId === entityId)
  const named = approved.filter(({ context }) => has(context, id))
  const projects = new Map<string, NonNullable<OpenItem['via']>>()
  if (!named.some(({ context }) => context.links.some(link => link.entityId === id && link.kind === 'project'))) {
    for (const { task, context } of named) {
      for (const link of context.links) {
        if (link.kind === 'project' && !projects.has(link.entityId)) {
          projects.set(link.entityId, { project: link.name, source: sourceOf(task) })
        }
      }
    }
  }
  const direct: OpenItem[] = []
  const indirect: OpenItem[] = []
  for (const { task, context, captureId } of approved) {
    if (task.completed) continue
    const item = { ...sourceOf(task), captureId }
    if (has(context, id)) direct.push({ ...item, via: null })
    else {
      const bridge = context.links.find(link => projects.has(link.entityId))
      if (bridge) indirect.push({ ...item, via: projects.get(bridge.entityId)! })
    }
  }
  return [...direct, ...indirect]
}

// Whole-sentence forms only: anything else said on the Speak screen is a task.
const OPEN_QUESTIONS = [
  /^מה (?:(?:עוד|עדיין) )?(?:(?:נשאר|נותר) )?(?:לי )?(?:(?:עוד|עדיין) )?פתוח (?:(?:מול|עם|אצל|לגבי|עבור|של) (?:ה?פרויקט )?|בפרויקט )(.+)$/u,
  /^what(?:['’]s| is) (?:still )?(?:open|outstanding|left) (?:with|for|on|from) (?:the )?(.+?)(?: project)?$/iu,
  /^was ist (?:(?:noch|bei|mit) )*(?:offen )(?:bei|mit|für) (.+)$/iu,
  /^was ist (?:noch )?(?:bei|mit|für) (.+?) (?:noch )?offen$/iu,
]

/** The name asked about in "what is still open with …?", or null for anything else. */
export function openQuestion(text: string): string | null {
  const asked = text.trim().replace(/[?.!\s]+$/u, '').replace(/\s+/gu, ' ')
  for (const pattern of OPEN_QUESTIONS) {
    const name = pattern.exec(asked)?.[1]
    // A second clause means there is something to do as well.
    if (name) return /[,.;:?!]|(?:^| )(?:and|und|then) | ו?ל\p{L}{3,} | ול\p{L}+/iu.test(name) ? null : name
  }
  return null
}
