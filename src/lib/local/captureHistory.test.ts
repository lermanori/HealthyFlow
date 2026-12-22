/**
 * Nothing dictated may drop out of sight (#336). The history lists what was
 * added recently and says whether the calendar has it, so a task that never
 * reached the calendar can still be found and sent again.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { captureHistory, groupCaptureHistory } from '../captureHistory'
import { newSpeakCapture } from '../speak'
import { createLocalTask } from './day'
import { localServices } from './services'
import { memoryDriver, mutateLocalDatabase, resetLocalStore, setLocalStoreDriver } from './store'

const USER = 'guest-1'
const NOW = new Date('2026-12-13T09:00:00.000Z')

async function addTask(title: string, createdAt: string, input: {
  scheduledDate?: string | null
  startTime?: string | null
  calendarRequested?: boolean
} = {}) {
  const row = await createLocalTask(USER, { title, type: 'task', category: 'work', duration: 30, ...input })
  await mutateLocalDatabase(USER, (current) => ({
    next: {
      ...current,
      tasks: current.tasks.map((task) => task.id === row.id ? { ...task, created_at: createdAt, updated_at: createdAt } : task),
    },
    result: undefined,
  }))
  return row.id
}

/** What the EventKit reconciler records once the calendar has the event. */
async function markInCalendar(id: string) {
  await mutateLocalDatabase(USER, (current) => {
    const row = current.tasks.find((task) => task.id === id)!
    return {
      next: {
        ...current,
        deviceCalendarLinks: [...current.deviceCalendarLinks, {
          itemId: id,
          eventIdentifier: `event-${id}`,
          status: 'synced' as const,
          error: null,
          itemUpdatedAt: row.updated_at ?? row.created_at,
          eventModifiedAt: null,
          updatedAt: '2026-12-13T08:30:00.000Z',
        }],
      },
      result: undefined,
    }
  })
}

const summary = async () => (await localServices.getCaptureHistory(USER, NOW))
  .map((entry) => [entry.title, entry.calendarState])

describe('Capture history', () => {
  beforeEach(() => {
    setLocalStoreDriver(memoryDriver())
  })

  it('says which tasks the calendar has, which are still waiting for it, and which were never sent', async () => {
    const call = await addTask('Call Danny', '2026-12-13T08:00:00.000Z', {
      scheduledDate: '2026-12-14', startTime: '10:00', calendarRequested: true,
    })
    await addTask('Send invoice', '2026-12-13T08:01:00.000Z', { scheduledDate: '2026-12-14', calendarRequested: true })
    await addTask('Someday idea', '2026-12-13T08:02:00.000Z')
    await markInCalendar(call)

    assert.deepEqual(await summary(), [
      ['Someday idea', 'not_sent'],
      ['Send invoice', 'waiting'],
      ['Call Danny', 'in_calendar'],
    ])
  })

  it('leaves out tasks older than 30 days and deleted ones', async () => {
    await addTask('Too old', '2026-11-12T09:00:00.000Z', { scheduledDate: '2026-11-13', calendarRequested: true })
    await addTask('Recent', '2026-11-14T09:00:00.000Z', { scheduledDate: '2026-11-15', calendarRequested: true })
    const removed = await addTask('Removed', '2026-12-12T09:00:00.000Z', { scheduledDate: '2026-12-13', calendarRequested: true })
    await mutateLocalDatabase(USER, (current) => ({
      next: {
        ...current,
        tasks: current.tasks.map((task) => task.id === removed ? { ...task, deleted_at: '2026-12-12T10:00:00.000Z' } : task),
      },
      result: undefined,
    }))

    assert.deepEqual(await summary(), [['Recent', 'waiting']])
  })

  it('reopens only committed rows after a partial save, then groups the retried row exactly once', async () => {
    const disk = memoryDriver()
    setLocalStoreDriver(disk)
    const source = newSpeakCapture(USER)
    const input = { title: 'Call', type: 'task', category: 'work' } as const
    const save = (rowId: string) => createLocalTask(USER, input, { ...source, rowId })
    const first = await save('first')
    await markInCalendar(first.id)
    const write = disk.write
    disk.write = async () => { throw new Error('Disk full') }
    await assert.rejects(save('second'), /Disk full/)
    disk.write = write
    resetLocalStore()
    const groups = async () => groupCaptureHistory(await localServices.getCaptureHistory(USER))
    const partial = await groups()
    assert.equal(partial.length, 1)
    assert.equal(partial[0].captureId, source.captureId)
    assert.deepEqual(partial[0].entries.map(task => task.id), [first.id])

    const legacy = await createLocalTask(USER, input)
    const other = newSpeakCapture(USER)
    await createLocalTask(USER, input, { ...other, rowId: 'first' })
    await save('first')
    const second = await save('second')
    resetLocalStore()
    const result = await groups()
    assert.equal(result.length, 3)
    const saved = result.find(group => group.captureId === source.captureId)!
    assert.deepEqual(new Map(saved.entries.map(task => [task.id, task.calendarState])),
      new Map([[first.id, 'in_calendar'], [second.id, 'not_sent']]))
    assert.equal(saved.entries.length, 2)
    assert.equal(result.find(group => !group.captureId)?.entries[0].id, legacy.id)
    assert.equal(result.find(group => group.captureId === other.captureId)?.entries.length, 1)
  })

  it('excludes foreign and deleted tasks and never guesses between conflicting links', async () => {
    const source = newSpeakCapture(USER)
    const add = (rowId: string) => createLocalTask(USER, {
      title: rowId, type: 'task', category: 'work',
    }, { ...source, rowId })
    const foreign = await add('foreign')
    const deleted = await add('deleted')
    const conflict = await add('conflict')
    await mutateLocalDatabase(USER, current => ({
      next: {
        ...current,
        tasks: current.tasks.map(task => task.id === foreign.id ? { ...task, user_id: 'other' }
          : task.id === deleted.id ? { ...task, deleted_at: NOW.toISOString() } : task),
        captureLinks: [...current.captureLinks, {
          taskId: conflict.id, captureId: newSpeakCapture(USER).captureId, rowId: 'other',
        }],
      },
      result: undefined,
    }))
    resetLocalStore()
    const history = await localServices.getCaptureHistory(USER)
    assert.deepEqual(history.map(entry => [entry.id, entry.captureId]), [[conflict.id, undefined]])
  })

  it('orders captures by the newest visible task and keeps unlinked tasks in place', () => {
    const entries = ['a', undefined, 'b', 'a', undefined].map(captureId => ({
      captureId, calendarState: 'waiting' as const,
    }))
    const groups = groupCaptureHistory(entries)
    assert.deepEqual(groups.map(group => group.captureId), ['a', undefined, 'b', undefined])
    assert.deepEqual(groups[0].entries, [entries[0], entries[3]])
  })

  it('keeps hosted records separate even if they contain a capture ID', () => {
    const input = { type: 'task', createdAt: NOW.toISOString(), captureId: newSpeakCapture(USER).captureId }
    const history = captureHistory([{ ...input, id: 'a' }, { ...input, id: 'b' }], () => false, NOW)
    assert.deepEqual(groupCaptureHistory(history).map(group => group.captureId), [undefined, undefined])
  })
})
