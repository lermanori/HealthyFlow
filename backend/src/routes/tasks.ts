import { logger } from '../utils/logger'
import express from 'express'
import { z } from 'zod'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../supabase-client'
import { authenticateToken, AuthRequest } from '../middleware/auth'
import { positionsFromIds } from '../utils/positionsFromIds'
import { parseHabitInstanceId } from '../utils/parseHabitInstanceId'
import { isPureDragUpdate } from '../utils/isPureDragUpdate'
import { deleteGoogleCalendarEvent, isGoogleCalendarNotConnectedError, syncTaskToGoogleCalendar } from '../calendar'
import { isCloudNotActiveError } from '../cloud-access'
import { HabitHistoryQuerySchema, HabitOutcomeInputSchema, HabitProgress, HabitProgressInputSchema, HabitProgressUpdateSchema } from '../habit-progress'
import { getItemsForDay, normalizeItemRows, reminderRowToClient } from '../day-summary'
import { CategorySchema, ItemTypeSchema, ReminderQuerySchema, RollbackDragMaterializationInputSchema } from '../task-contracts'

const router = express.Router()

const ReorderBody = z.object({ ids: z.array(z.string()).nonempty() })
const DeleteBody = z.object({
  deleteScope: z.enum(['instance', 'habit']).optional(),
})
const HabitTargetSchema = z.object({
  value: z.number().positive().max(100000),
  unit: z.enum(['minutes', 'reps', 'count']),
}).nullable()

router.get('/habits/history', authenticateToken, async (req: AuthRequest, res) => {
  const parsed = HabitHistoryQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues })
  try {
    res.json(await HabitProgress.history(req.user.userId, parsed.data))
  } catch (error: any) {
    res.status(error.status ?? 500).json({ error: error.message ?? 'Database error' })
  }
})

router.post('/:id/habit-progress', authenticateToken, async (req: AuthRequest, res) => {
  const parsed = HabitProgressInputSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues })
  try {
    const result = await HabitProgress.add(req.user.userId, req.params.id, parsed.data)
    res.status(201).json(result)
  } catch (error: any) {
    res.status(error.status ?? 500).json({ error: error.message ?? 'Database error' })
  }
})

router.get('/:id/habit-progress', authenticateToken, async (req: AuthRequest, res) => {
  try {
    res.json(await HabitProgress.get(req.user.userId, req.params.id, typeof req.query.date === 'string' ? req.query.date : undefined))
  } catch (error: any) {
    res.status(error.status ?? 500).json({ error: error.message ?? 'Database error' })
  }
})

router.patch('/:id/habit-progress/:entryId', authenticateToken, async (req: AuthRequest, res) => {
  const parsed = HabitProgressUpdateSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues })
  try {
    res.json(await HabitProgress.update(req.user.userId, req.params.id, req.params.entryId, parsed.data, req.body.date))
  } catch (error: any) {
    res.status(error.status ?? 500).json({ error: error.message ?? 'Database error' })
  }
})

router.delete('/:id/habit-progress/:entryId', authenticateToken, async (req: AuthRequest, res) => {
  try {
    res.json(await HabitProgress.remove(req.user.userId, req.params.id, req.params.entryId, typeof req.query.date === 'string' ? req.query.date : undefined))
  } catch (error: any) {
    res.status(error.status ?? 500).json({ error: error.message ?? 'Database error' })
  }
})

router.put('/:id/habit-outcome', authenticateToken, async (req: AuthRequest, res) => {
  const parsed = HabitOutcomeInputSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues })
  try {
    res.json(await HabitProgress.setOutcome(req.user.userId, req.params.id, parsed.data))
  } catch (error: any) {
    res.status(error.status ?? 500).json({ error: error.message ?? 'Database error' })
  }
})

// Compensate a failed multi-write drag after a virtual Habit instance was
// materialized. The real row and synthetic id must describe the same owner,
// parent Habit, and date before the row can be hard-deleted.
router.post('/:id/rollback-drag-materialization', authenticateToken, async (req: AuthRequest, res) => {
  const parsed = RollbackDragMaterializationInputSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues })

  const virtual = parseHabitInstanceId(parsed.data.virtualId)
  if (!virtual) return res.status(400).json({ error: 'Invalid virtual Habit instance id' })

  try {
    const row = await db.getTaskById(req.params.id)
    if (!row || row.user_id !== req.user.userId) {
      return res.status(403).json({ error: 'Forbidden' })
    }
    if (
      row.type !== 'habit'
      || row.original_habit_id !== virtual.originalHabitId
      || row.scheduled_date !== virtual.date
    ) {
      return res.status(409).json({ error: 'Habit materialization does not match the failed drag' })
    }

    await db.deleteTask(row.id)
    res.json({ success: true })
  } catch (error) {
    res.status(500).json({ error: 'Database error' })
  }
})

function normalizeLocation(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function clientTimeZone(req: AuthRequest): string | undefined {
  const value = req.header('x-client-time-zone')
  return value && value.length <= 100 ? value : undefined
}

// Shared PUT/materialize response shape (DB row → API task).
function formatTaskResponse(row: any, opts: { isHabitInstance?: boolean } = {}) {
  const targetValue = row.habit_target_value == null ? null : Number(row.habit_target_value)
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    category: row.category,
    startTime: row.start_time,
    location: row.location ?? null,
    duration: row.duration,
    repeat: row.repeat_type,
    completed: Boolean(row.completed),
    scheduledDate: row.scheduled_date,
    ...(row.calendar_requested ? { calendarRequested: true } : {}),
    createdAt: row.created_at,
    originalHabitId: row.original_habit_id,
    isHabitInstance: opts.isHabitInstance ?? Boolean(row.original_habit_id),
    rolledOverFromTaskId: row.rolled_over_from_task_id,
    originalCreatedAt: row.original_created_at,
    position: row.position ?? null,
    googleEventId: row.google_event_id ?? null,
    syncedToGoogle: Boolean(row.synced_to_google),
    googleSyncStatus: row.google_sync_status ?? 'pending',
    ...(row.type === 'workout' && row.workout_plan_id ? {
      workoutInfo: { workoutPlanId: row.workout_plan_id },
    } : {}),
    ...(row.type === 'habit' ? { habitInfo: {
      target: targetValue == null ? null : { value: targetValue, unit: row.habit_target_unit },
      outcome: row.habit_outcome ?? (row.completed ? 'completed' : 'pending'),
      progressTotal: 0,
    } } : {}),
  }
}

async function syncTaskRowToGoogle(row: any, timeZone?: string) {
  try {
    const result = await syncTaskToGoogleCalendar(row, timeZone)
    return db.updateTask(row.id, {
      google_event_id: result.googleEventId,
      synced_to_google: result.synced,
      google_sync_status: result.status,
    })
  } catch (error) {
    if (isGoogleCalendarNotConnectedError(error) || isCloudNotActiveError(error)) {
      return db.updateTask(row.id, {
        google_event_id: null,
        synced_to_google: false,
        google_sync_status: 'skipped',
      })
    }

    console.error('Backend - Google Calendar task sync failed:', error)
    await db.updateTask(row.id, {
      synced_to_google: false,
      google_sync_status: 'failed',
    })
    throw error
  }
}

async function deleteGoogleEventsForRows(userId: string, rows: any[]) {
  await Promise.all(
    rows
      .filter(row => row.google_event_id)
      .map(row => deleteGoogleCalendarEventIfConnected(userId, row.google_event_id))
  )
}

async function deleteGoogleCalendarEventIfConnected(userId: string, googleEventId: string) {
  try {
    await deleteGoogleCalendarEvent(userId, googleEventId)
  } catch (error) {
    if (isGoogleCalendarNotConnectedError(error) || isCloudNotActiveError(error)) {
      return
    }
    throw error
  }
}

// Get tasks
// Items the reminder surface could act on. Polled once a minute per open tab,
// so it returns a bounded, narrow projection rather than the account's history
// — see db.getReminderCandidates for what the bound is and why it is not today.
router.get('/reminders', authenticateToken, async (req: AuthRequest, res) => {
  const parsed = ReminderQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues })

  try {
    const rows = await db.getReminderCandidates(req.user.userId, parsed.data.today)
    res.json(rows.map(reminderRowToClient))
  } catch (error) {
    console.error('Backend - Error getting reminder items:', error)
    res.status(500).json({ error: 'Database error' })
  }
})

router.get('/', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user.userId
  const { date } = req.query

  logger.debug('Backend - Getting tasks', { userId, date })

  try {
    const formattedTasks = date
      ? await getItemsForDay(userId, date as string)
      : await normalizeItemRows(await db.getTasksByUserId(userId))

    // Count, not payload. Dumping the whole response body buried every other
    // log line — including the calendar failures this trace sits next to — and
    // an entire account's Items is not something to write to a log anyway.
    logger.debug('Backend - Tasks being sent', { userId, date, count: formattedTasks.length })
    res.json(formattedTasks)
  } catch (error) {
    console.error('Backend - Error getting tasks:', error)
    res.status(500).json({ error: 'Database error' })
  }
})

// Add task
router.post('/', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user.userId
  const { title, type, category, startTime, duration, repeat } = req.body
  const parsedType = ItemTypeSchema.safeParse(type)
  if (!parsedType.success) {
    return res.status(400).json({ error: parsedType.error.issues })
  }
  const itemType = parsedType.data
  const parsedCategory = CategorySchema.safeParse(category)
  if (!parsedCategory.success) {
    return res.status(400).json({ error: parsedCategory.error.issues })
  }
  const location = itemType === 'task' ? normalizeLocation(req.body.location) : null
  const parsedTarget = itemType === 'habit' ? HabitTargetSchema.safeParse(req.body.habitTarget ?? null) : null
  if (parsedTarget && !parsedTarget.success) return res.status(400).json({ error: parsedTarget.error.issues })
  const workoutPlanId = itemType === 'workout' && typeof req.body.workoutInfo?.workoutPlanId === 'string'
    ? req.body.workoutInfo.workoutPlanId
    : null
  if (itemType === 'workout' && !workoutPlanId) {
    return res.status(400).json({ error: 'A planned Workout must reference a Workout plan' })
  }
  const projectId = typeof req.body.projectId === 'string' && req.body.projectId ? req.body.projectId : null
  // Normalize at the write boundary (ADR-0002): a time implies a day — start_time
  // with no scheduled_date is scheduled for today. No date and no time stays someday.
  let scheduledDate = req.body.scheduledDate
  if (startTime && !scheduledDate) {
    scheduledDate = new Date().toISOString().slice(0, 10)
  }

  logger.debug('Backend - Adding task with scheduledDate:', scheduledDate)
  logger.debug('Backend - Task details:', { title, type, category, startTime, duration, repeat, scheduledDate })

  try {
    // Project identity is never accepted from the body on trust. This route is
    // also used outside Work, so it must enforce the same ownership boundary.
    if (projectId) {
      const project = await db.getProjectById(projectId)
      if (!project) return res.status(404).json({ error: 'Project not found' })
      if (project.user_id !== userId) return res.status(403).json({ error: 'Forbidden' })
    }

    if (workoutPlanId) {
      const plan = await db.getWorkoutPlanById(workoutPlanId)
      if (!plan) return res.status(404).json({ error: 'Workout plan not found' })
      if (plan.user_id !== userId) return res.status(403).json({ error: 'Forbidden' })
    }

    // For untimed tasks, append to end of Anytime backlog (MAX position + 1, or null)
    let position: number | null = null
    if (itemType !== 'habit' && !startTime && scheduledDate) {
      position = await db.getNextPosition(userId, scheduledDate)
    }

    const taskData = {
      id: uuidv4(),
      user_id: userId,
      title,
      type: itemType,
      category: parsedCategory.data,
      start_time: startTime,
      location,
      duration,
      repeat_type: repeat,
      // Daily Habits are undated templates. Their selected day is represented by
      // a virtual/materialized instance, never by dating the parent row.
      scheduled_date: itemType === 'habit' ? null : scheduledDate,
      position,
      // The client has sent projectId since Projects shipped, but there was no
      // column to put it in. Persisting it is what makes an Item added here
      // appear among its Project's Task records in Work.
      project_id: projectId,
      habit_target_value: parsedTarget?.success ? parsedTarget.data?.value ?? null : null,
      habit_target_unit: parsedTarget?.success ? parsedTarget.data?.unit ?? null : null,
      habit_outcome: null,
      workout_plan_id: workoutPlanId,
    }

    let task = await db.createTask(taskData)
    if (task.type === 'task' && task.scheduled_date && task.start_time) {
      task = await syncTaskRowToGoogle(task, clientTimeZone(req))
    }

    res.json({
      id: task.id,
      title: task.title,
      type: task.type,
      category: task.category,
      startTime: task.start_time,
      location: task.location ?? null,
      duration: task.duration,
      repeat: task.repeat_type,
      completed: false,
      scheduledDate: task.scheduled_date,
      createdAt: task.created_at,
      rolledOverFromTaskId: task.rolled_over_from_task_id,
      originalCreatedAt: task.original_created_at,
      position: task.position ?? null,
      ...(task.type === 'workout' && task.workout_plan_id ? {
        workoutInfo: { workoutPlanId: task.workout_plan_id },
      } : {}),
      ...(task.type === 'habit' ? {
        habitInfo: {
          target: task.habit_target_value == null ? null : { value: Number(task.habit_target_value), unit: task.habit_target_unit },
          outcome: 'pending',
          progressTotal: 0,
        },
      } : {}),
      googleEventId: task.google_event_id ?? null,
      syncedToGoogle: Boolean(task.synced_to_google),
      googleSyncStatus: task.google_sync_status ?? 'pending',
    })
  } catch (error) {
    res.status(500).json({ error: 'Database error' })
  }
})

// Update task
router.put('/:id', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user.userId
  const taskId = req.params.id
  const updates = req.body
  const editScope: 'instance' | 'habit' = updates.editScope === 'habit' ? 'habit' : 'instance'

  const updateData: any = {}

  if (updates.title !== undefined) {
    updateData.title = updates.title
  }
  if (updates.startTime !== undefined) {
    updateData.start_time = updates.startTime
  }
  if (updates.duration !== undefined) {
    updateData.duration = updates.duration
  }
  if (updates.category !== undefined) {
    const parsedCategory = CategorySchema.safeParse(updates.category)
    if (!parsedCategory.success) {
      return res.status(400).json({ error: parsedCategory.error.issues })
    }
    updateData.category = parsedCategory.data
  }
  if (updates.location !== undefined) {
    updateData.location = normalizeLocation(updates.location)
  }
  if (typeof updates.calendarRequested === 'boolean') updateData.calendar_requested = updates.calendarRequested
  if (updates.scheduledDate !== undefined) {
    updateData.scheduled_date = updates.scheduledDate
  }
  if (updates.completed !== undefined) {
    updateData.completed = updates.completed
    if (updates.completed) {
      updateData.completed_at = new Date().toISOString()
    } else {
      updateData.completed_at = null
    }
  }
  if (updates.position !== undefined) {
    updateData.position = updates.position
  }
  if (updates.habitTarget !== undefined) {
    if (editScope !== 'habit') return res.status(400).json({ error: 'Habit targets can only be changed for the whole Habit' })
    const parsedTarget = HabitTargetSchema.safeParse(updates.habitTarget)
    if (!parsedTarget.success) return res.status(400).json({ error: parsedTarget.error.issues })
    updateData.habit_target_value = parsedTarget.data?.value ?? null
    updateData.habit_target_unit = parsedTarget.data?.unit ?? null
  }

  if (Object.keys(updateData).length === 0) {
    return res.status(400).json({ error: 'No valid fields to update' })
  }

  // Habit edits carry a scope: 'habit' changes the whole habit (today + future),
  // 'instance' (default) keeps the change to that one day. Drags ignore this.
  try {
    // A habit interaction can target three identities; resolve all of them to the
    // parent habit id + the affected date (and the existing per-day row, if any):
    //  - virtual instance (synthetic id `${habitId}-${date}`) → task is the parent
    //  - materialized instance (real row with original_habit_id) → task is that row
    //  - the parent habit row itself (dated day)
    const parsedVirtual = parseHabitInstanceId(taskId)
    const lookupId = parsedVirtual ? parsedVirtual.originalHabitId : taskId
    const task = await db.getTaskById(lookupId)
    if (!task || task.user_id !== userId) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    let parentHabitId: string | null = null
    let instanceRow: any = null
    let instanceDate: string | null = null
    if (parsedVirtual) {
      parentHabitId = task.id
      instanceDate = parsedVirtual.date
    } else if (task.type === 'habit' && task.original_habit_id) {
      instanceRow = task
      parentHabitId = task.original_habit_id
      instanceDate = task.scheduled_date
    } else if (task.type === 'habit' && task.repeat_type) {
      parentHabitId = task.id
      instanceDate = task.scheduled_date
    }

    if (parentHabitId) {
      if (updateData.location !== undefined) {
        delete updateData.location
        if (Object.keys(updateData).length === 0) {
          return res.status(400).json({ error: 'No valid fields to update' })
        }
      }

      // DRAG (pure start_time/position): always a per-day override, never the parent.
      // The timeline dedup prefers the instance over the parent for the day. (#28)
      if (isPureDragUpdate(updateData)) {
        if (instanceRow) {
          const updated = await db.updateTask(instanceRow.id, updateData)
          return res.json(formatTaskResponse(updated, { isHabitInstance: true }))
        }
        // Omit `completed` so dragging a completed instance keeps it completed.
        const materialized = await db.createHabitInstance(parentHabitId, instanceDate!, userId, {
          ...(updateData.start_time !== undefined ? { start_time: updateData.start_time } : {}),
          ...(updateData.position !== undefined ? { position: updateData.position } : {}),
        })
        return res.json(formatTaskResponse(materialized, { isHabitInstance: true }))
      }

      // EDIT — WHOLE HABIT: update the parent for future virtual instances and the
      // selected day's instance so the change takes effect immediately. Other
      // materialized days remain historical snapshots. Don't write scheduled_date
      // to the parent because a recurring Habit has no single date.
      if (editScope === 'habit') {
        const habitUpdate = { ...updateData }
        delete habitUpdate.scheduled_date
        const updatedHabit = await db.updateTask(parentHabitId, habitUpdate)
        if (!instanceDate) {
          return res.json(formatTaskResponse(updatedHabit, { isHabitInstance: false }))
        }

        const selectedInstance = instanceRow
          ? await db.updateTask(instanceRow.id, habitUpdate)
          : await db.createHabitInstance(parentHabitId, instanceDate, userId)

        if (updates.habitTarget !== undefined && selectedInstance.habit_target_value != null) {
          const recalculated = await HabitProgress.recalculateTargetDay(userId, selectedInstance.id, instanceDate)
          return res.json(recalculated.habit)
        }
        return res.json(formatTaskResponse(selectedInstance, { isHabitInstance: true }))
      }

      // EDIT — THIS DAY ONLY: keep the change on a per-day instance.
      if (instanceRow) {
        const updated = await db.updateTask(instanceRow.id, updateData)
        return res.json(formatTaskResponse(updated, { isHabitInstance: true }))
      }
      // Virtual day or parent-row day: materialize an instance carrying the edits.
      const materialized = await db.createHabitInstance(
        parentHabitId,
        updateData.scheduled_date || instanceDate!,
        userId,
        {
          // Omit `completed` so editing a completed day keeps it completed.
          ...(updateData.start_time !== undefined ? { start_time: updateData.start_time } : {}),
          ...(updateData.title !== undefined ? { title: updateData.title } : {}),
          ...(updateData.category !== undefined ? { category: updateData.category } : {}),
          ...(updateData.duration !== undefined ? { duration: updateData.duration } : {}),
          ...(updateData.position !== undefined ? { position: updateData.position } : {}),
        }
      )
      return res.json(formatTaskResponse(materialized, { isHabitInstance: true }))
    }

    // Regular (non-habit) task update path. Normalize at the write boundary
    // (ADR-0002): giving a someday task a start_time with no date schedules it for
    // today (dragging out of the someday bucket onto a slot).
    if (updateData.start_time && updates.scheduledDate === undefined && !task.scheduled_date) {
      updateData.scheduled_date = new Date().toISOString().slice(0, 10)
    }
    let updatedTask = await db.updateTask(taskId, updateData)
    if (updatedTask.type === 'task') {
      updatedTask = await syncTaskRowToGoogle(updatedTask, clientTimeZone(req))
    }
    return res.json(formatTaskResponse(updatedTask, { isHabitInstance: false }))
  } catch (error) {
    res.status(500).json({ error: 'Database error' })
  }
})

// Batch-reorder untimed tasks (Anytime backlog)
router.patch('/reorder', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user.userId
  const parsed = ReorderBody.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ error: 'ids must be a non-empty array of strings' })
  }
  const { ids } = parsed.data

  try {
    const pairs = positionsFromIds(ids)
    // Owner-scoped batch write: db.reorderTasks filters each update by user_id so a
    // user can only reorder their own tasks (mirrors the ownership guard on PUT /:id).
    // ponytail: N parallel updates beats N serial; an rpc would be one call but adds a
    // migration dependency. Swap to rpc if contention matters.
    await db.reorderTasks(userId, pairs)
    res.json({ success: true, updated: pairs.length })
  } catch (error) {
    res.status(500).json({ error: 'Database error' })
  }
})

// Complete task
router.post('/complete/:id', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user.userId
  const taskId = req.params.id

  try {
    // Check if this is a virtual habit instance (format: originalId-date)
    const parsedInstance = parseHabitInstanceId(taskId)
    if (parsedInstance) {
      const result = await HabitProgress.setOutcome(userId, taskId, { outcome: 'completed', date: parsedInstance.date })
      res.json(result.habit)
    } else {
      const existing = await db.getTaskById(taskId)
      if (existing?.type === 'habit') {
        const result = await HabitProgress.setOutcome(userId, taskId, { outcome: 'completed', date: existing.scheduled_date })
        return res.json(result.habit)
      }
      // Handle regular task or existing habit instance completion (carried tasks are
      // real rows now — they complete here via the normal path, ADR-0002).
      const task = await db.updateTask(taskId, {
        completed: true,
        completed_at: new Date().toISOString()
      })

      res.json({
        id: task.id,
        title: task.title,
        type: task.type,
        category: task.category,
        startTime: task.start_time,
        duration: task.duration,
        location: task.location ?? null,
        repeat: task.repeat_type,
        completed: Boolean(task.completed),
        scheduledDate: task.scheduled_date,
        createdAt: task.created_at,
        originalHabitId: task.original_habit_id,
        rolledOverFromTaskId: task.rolled_over_from_task_id,
        originalCreatedAt: task.original_created_at
      })
    }
  } catch (error) {
    console.error('Backend - Error completing task:', error)
    res.status(500).json({ error: 'Database error' })
  }
})

// Delete task
router.delete('/:id', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user.userId
  const taskId = req.params.id
  const parsedBody = DeleteBody.safeParse(req.body ?? {})
  if (!parsedBody.success) {
    return res.status(400).json({ error: 'Invalid delete scope' })
  }
  const deleteScope = parsedBody.data.deleteScope ?? 'instance'

  try {
    const parsedVirtual = parseHabitInstanceId(taskId)
    const lookupId = parsedVirtual ? parsedVirtual.originalHabitId : taskId
    const task = await db.getTaskById(lookupId)
    if (!task || task.user_id !== userId) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    if (parsedVirtual) {
      if (task.type !== 'habit') {
        return res.status(400).json({ error: 'Task is not a recurring habit' })
      }
      if (deleteScope === 'habit') {
        const rows = await db.getHabitSeriesRows(task.id, userId)
        await deleteGoogleEventsForRows(userId, rows)
        await db.deleteHabitSeries(task.id, userId)
      } else {
        await db.softDeleteHabitInstance(task.id, parsedVirtual.date, userId)
      }
      return res.json({ success: true })
    }

    if (task.type === 'habit') {
      const parentHabitId = task.original_habit_id || task.id
      if (deleteScope === 'habit') {
        const rows = await db.getHabitSeriesRows(parentHabitId, userId)
        await deleteGoogleEventsForRows(userId, rows)
        await db.deleteHabitSeries(parentHabitId, userId)
      } else if (task.original_habit_id) {
        if (task.google_event_id) {
          await deleteGoogleCalendarEventIfConnected(userId, task.google_event_id)
        }
        await db.softDeleteTask(task.id)
      } else if (task.scheduled_date) {
        await db.softDeleteHabitInstance(parentHabitId, task.scheduled_date, userId)
      } else {
        return res.status(400).json({ error: 'Recurring habit delete requires a habit scope' })
      }
      return res.json({ success: true })
    }

    if (task.google_event_id) {
      await deleteGoogleCalendarEventIfConnected(userId, task.google_event_id)
    }
    await db.deleteTask(taskId)
    res.json({ success: true })
  } catch (error) {
    res.status(500).json({ error: 'Database error' })
  }
})

// Delete all tasks for a specific day or all tasks
router.delete('/', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user.userId
  const { date } = req.query

  try {
    const tasks = await db.getTasksByUserId(userId, date as string | undefined)
    await Promise.all(
      tasks
        .filter((task: any) => task.google_event_id)
        .map((task: any) => deleteGoogleCalendarEventIfConnected(userId, task.google_event_id))
    )
    await db.deleteTasksByUserId(userId, date as string)
    res.json({ success: true })
  } catch (error) {
    res.status(500).json({ error: 'Database error' })
  }
})

// Mark tasks as overdue notified
router.patch('/overdue-notified', authenticateToken, async (req: AuthRequest, res) => {
  const userId = req.user.userId
  const { taskIds } = req.body
  
  if (!Array.isArray(taskIds) || taskIds.length === 0) {
    return res.status(400).json({ error: 'taskIds must be a non-empty array' })
  }
  
  try {
    await db.updateTasksOverdueNotified(userId, taskIds)
    res.json({ success: true, updated: taskIds.length })
  } catch (error) {
    res.status(500).json({ error: 'Database error' })
  }
})

export { router as taskRoutes }
