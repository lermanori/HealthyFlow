import { captureReplySchema } from '../../src/capture-schema'

const schema = captureReplySchema('Ask Danny about Atlas. Send him the quote by Friday.')
const task = {
  id: '11111111-1111-4111-8111-111111111111',
  capability: 'add_task',
  args: { title: 'Send quote' },
}
const context = {
  speaker: 'self',
  mentions: [
    { kind: 'person', name: 'Danny', evidence: 'Danny' },
    { kind: 'project', name: 'Atlas', evidence: 'about Atlas' },
  ],
  actions: [{
    links: [
      { mentionIndex: 0, role: 'recipient', evidence: 'Send him', reason: 'him refers to Danny' },
      { mentionIndex: 1, role: 'subject', evidence: 'about Atlas', reason: 'quote for Atlas' },
    ],
    deadline: { date: '2026-12-25', time: null, evidence: 'by Friday' },
  }],
}
const reply = { pendingActions: [task], captureContext: context }

it('accepts old task-only replies and genuine empty results without inventing context', () => {
  expect(schema.parse({ pendingActions: [] })).toEqual({ pendingActions: [] })
  const old = schema.parse({ pendingActions: [task] })
  expect(old.captureContext).toBeUndefined()
  expect(old.pendingActions[0].args).toEqual({ title: 'Send quote', category: 'personal' })
})

it('rejects repeated pending action IDs before assigning local row IDs', () => {
  expect(schema.safeParse({ pendingActions: [task, task] }).success).toBe(false)
})

it('keeps a deadline independent of calendar placement and local suggestions', () => {
  const parsed = schema.parse(reply)
  expect(parsed.captureContext).toEqual(context)
  expect(parsed.pendingActions[0].args.scheduledDate).toBeUndefined()
  expect(parsed.pendingActions[0].args.startTime).toBeUndefined()
  const placed = schema.parse({
    ...reply,
    pendingActions: [{ ...task, args: { ...task.args, scheduledDate: '2026-12-23', startTime: '09:00' } }],
  })
  expect(placed.captureContext?.actions[0].deadline).toEqual(context.actions[0].deadline)
  expect(placed.pendingActions[0].args.scheduledDate).toBe('2026-12-23')
})

const action = context.actions[0]
const link = action.links[0]
it.each([
  { actions: [] },
  { actions: [action, action] },
  { mentions: [] },
  { speaker: 'foreign-user' },
  { mentions: [{ ...context.mentions[0], entityId: task.id }, context.mentions[1]] },
  { actions: [{ ...action, deadline: { ...action.deadline, date: '2026-02-30' } }] },
  { actions: [{ ...action, deadline: { ...action.deadline, evidence: 'by Thursday' } }] },
  ...[{ mentionIndex: 2 }, { mentionIndex: -1 }, { mentionIndex: 0.5 }, { role: 'owner-id' },
    { reason: ' ' }, { evidence: 'invented' }].map(change => ({
    actions: [{ ...action, links: [{ ...link, ...change }] }],
  })),
])('rejects malformed or ungrounded context %#', change => {
  expect(schema.safeParse({ ...reply, captureContext: { ...context, ...change } }).success).toBe(false)
})

it.each([
  { capability: 'add_habit' },
  { args: { title: '  ' } },
  { args: { title: 'Send', startTime: '27:30' } },
  { args: { title: 'Send', scheduledDate: '2026-02-31' } },
  { args: { title: 'Send', owner: 'another-user' } },
])('rejects the entire reply if a later task is invalid %#', change => {
  const other = { ...task, id: '22222222-2222-4222-8222-222222222222', ...change }
  expect(schema.safeParse({ pendingActions: [task, other] }).success).toBe(false)
})
