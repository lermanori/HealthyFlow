/**
 * Nothing dictated may drop out of sight (#336). The history lists what was
 * added recently and says whether the calendar has it, so a task that never
 * reached the calendar can still be found and sent again.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { createLocalTask } from './day'
import { localServices } from './services'
import { memoryDriver, mutateLocalDatabase, setLocalStoreDriver } from './store'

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
})
