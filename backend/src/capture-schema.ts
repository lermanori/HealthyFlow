import { z } from 'zod'
import { AddTaskInput } from './task-contracts'

// Only the calendar fields in add_task describe placement. Suggested slots
// are computed on the device. Neither supplies a missing commitment.
const Evidence = z.string().trim().min(1).max(240)
const Mention = z.strictObject({
  kind: z.enum(['person', 'company', 'project', 'topic']),
  name: z.string().trim().min(1).max(120),
  evidence: Evidence,
})
const Link = z.strictObject({
  mentionIndex: z.int().nonnegative(),
  role: z.enum(['recipient', 'contact', 'subject', 'participant']),
  evidence: Evidence,
  reason: z.string().trim().min(1).max(240),
})
const Deadline = z.strictObject({
  date: z.iso.date(),
  time: z.iso.time({ precision: -1 }).nullable(),
  evidence: Evidence,
})

// One entry per pending action, in proposal order. Indices are zero-based
// and scoped to this reply. No account or persisted entity IDs are accepted.
export const CaptureContextSchema = z.strictObject({
  speaker: z.literal('self'),
  mentions: z.array(Mention).max(100),
  actions: z.array(z.strictObject({
    links: z.array(Link).max(30),
    deadline: Deadline.nullable(),
  })).max(100),
})
export type CaptureContext = z.infer<typeof CaptureContextSchema>

const CaptureTask = z.object({
  id: z.string().trim().min(1),
  capability: z.literal('add_task'),
  args: AddTaskInput.strict().extend({ scheduledDate: z.iso.date().nullish() }),
})

/** Validate the complete proposal before making any editable rows. The
 * surrounding chat envelope (message, previews, tool events) stays opaque. */
export function captureReplySchema(dictation: string) {
  return z.object({
    pendingActions: z.array(CaptureTask),
    captureContext: CaptureContextSchema.optional(),
  }).superRefine(({ pendingActions, captureContext }, ctx) => {
    if (new Set(pendingActions.map(task => task.id)).size !== pendingActions.length) {
      ctx.addIssue({ code: 'custom', message: 'Duplicate pending task' })
    }
    if (!captureContext) return // Legacy add_task replies.
    const { actions, mentions } = captureContext
    if (actions.length !== pendingActions.length) {
      ctx.addIssue({ code: 'custom', message: 'Expected one context per task' })
    }
    const checkEvidence = ({ evidence }: { evidence: string }) => {
      if (!dictation.includes(evidence)) {
        ctx.addIssue({ code: 'custom', message: 'Evidence missing from dictation' })
      }
    }
    mentions.forEach(checkEvidence)
    for (const { links, deadline } of actions) {
      if (deadline) checkEvidence(deadline)
      for (const link of links) {
        if (!mentions[link.mentionIndex]) {
          ctx.addIssue({ code: 'custom', message: 'Unknown mention' })
        }
        checkEvidence(link)
      }
    }
  })
}

// Default export for browser modules also loaded by the Node test runner.
export default { CaptureContextSchema }
