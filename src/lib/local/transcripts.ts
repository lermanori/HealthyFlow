import { Directory, type Filesystem } from '@capacitor/filesystem'
import { z } from 'zod'
import type { SpeakReview } from '../speak'
import { filesystemDriver, type LocalStoreDriver } from './store'

const lifetime = 30 * 86_400_000
const captureIdSchema = z.uuid()
const prefix = 'hf-transcript.'
type Source = Pick<SpeakReview, 'owner' | 'captureId'>

// A separate file per capture. Expire even signed-out owners' files by name,
// without opening their text or loading anything into a day, sync or query cache.
const ownerKey = (owner: string) => Array.from(new TextEncoder().encode(owner),
  byte => byte.toString(16).padStart(2, '0')).join('')

export function transcriptStore(disk: LocalStoreDriver, now = Date.now) {
  async function files() {
    return (await disk.list()).flatMap(name => {
      if (!name.startsWith(prefix)) return []
      const [timestamp, key, captureId, extra] = name.slice(prefix.length).split('.')
      if (extra !== undefined || !/^\d+$/.test(timestamp) || !key || !captureIdSchema.safeParse(captureId).success) return []
      return [{ name, key, captureId, approved: Number(timestamp) }]
    })
  }
  const valid = (approved: number) => approved <= now() && now() < approved + lifetime
  async function owned(owner: string, id?: string) {
    const key = ownerKey(owner)
    return (await files()).filter(file => file.key === key && (id === undefined || file.captureId === id))
  }

  // Serialize erasure with pending writes, including account deletion.
  let pending = Promise.resolve()
  function run<T>(operation: () => Promise<T>) {
    const result = pending.then(operation)
    pending = result.then(() => undefined, () => undefined)
    return result
  }

  return {
    has: (owner: string) => run(async () => (await owned(owner)).some(file => valid(file.approved))),
    keep: ({ owner, captureId, draft }: Source & { draft: string }) => run(async () => {
      if (!owner || !draft.trim() || !captureIdSchema.safeParse(captureId).success) throw new Error('Invalid transcript')
      if ((await owned(owner, captureId)).length) return
      await disk.write(prefix + [now(), ownerKey(owner), captureId].join('.'), draft)
    }),
    read: ({ owner, captureId }: Source) => run(async () => {
      const matches = await owned(owner, captureId)
      if (!matches.length) return null
      if (matches.length > 1) throw new Error('Ambiguous transcript')
      const { name, approved } = matches[0]
      const text = valid(approved) ? await disk.read(name) : null
      if (valid(approved)) return text
      await disk.remove(name)
      return null
    }),
    erase: (owner: string, captureId?: string) => run(async () => {
      for (const file of await owned(owner, captureId)) await disk.remove(file.name)
    }),
    /** A Guest signing in: their transcripts follow the day they kept, with the
     * expiry they had, or are erased with the day they discarded. */
    handOver: (from: string, to: string, keep: boolean) => run(async () => {
      if (from === to) return
      for (const { name, captureId, approved } of await owned(from)) {
        if (keep && valid(approved) && !(await owned(to, captureId)).length) {
          const text = await disk.read(name)
          if (text === null) throw new Error('Transcript could not be read')
          await disk.write(prefix + [approved, ownerKey(to), captureId].join('.'), text)
        }
        await disk.remove(name)
      }
    }),
    sweep: () => run(async () => {
      let next: number | null = null
      for (const { name, approved } of await files()) {
        if (!valid(approved)) await disk.remove(name)
        else if (next === null || approved + lifetime < next) next = approved + lifetime
      }
      return next
    }),
  }
}

// iOS has no Library/NoCloud folder until something is written there.
export const transcriptDriver = (files?: typeof Filesystem) => filesystemDriver(
  Directory.LibraryNoCloud, name => name.startsWith(prefix), { files, createFolder: true })
export const transcripts = transcriptStore(transcriptDriver())
export const TRANSCRIPTS_CHECKED = 'healthyflow:transcripts-checked'
export const TRANSCRIPTS_CHANGED = 'healthyflow:transcripts-changed'

// Timers can be suspended in the background and cannot span 30 days in one hop.
export function monitorTranscripts(onError: () => void) {
  let timer: number | undefined
  let stopped = false
  function refresh() {
    window.clearTimeout(timer)
    void transcripts.sweep().then(next => {
      if (stopped) return
      window.clearTimeout(timer)
      if (next !== null) timer = window.setTimeout(refresh, Math.min(next - Date.now(), 2_000_000_000))
    }).catch(() => {
      if (stopped) return
      onError()
      timer = window.setTimeout(refresh, 60_000)
    }).finally(() => {
      if (!stopped) window.dispatchEvent(new Event(TRANSCRIPTS_CHECKED))
    })
  }
  refresh()
  window.addEventListener(TRANSCRIPTS_CHANGED, refresh)
  window.addEventListener('healthyflow:app-state', refresh)
  document.addEventListener('visibilitychange', refresh)
  return () => {
    stopped = true
    window.clearTimeout(timer)
    window.removeEventListener(TRANSCRIPTS_CHANGED, refresh)
    window.removeEventListener('healthyflow:app-state', refresh)
    document.removeEventListener('visibilitychange', refresh)
  }
}
