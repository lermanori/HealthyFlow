import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { captureTasksPrompt } from './capture-prompt'
import { CaptureContextSchema, captureReplySchema } from './capture-schema'
import { Openai } from './openai'
import { AddTaskInput, CategorySchema } from './task-contracts'

// Keep each task and its links together on the wire. Strict structured output
// uses explicit nulls. The model may not supply IDs, affiliations or free-form
// explanations about people.
const ContextAction = CaptureContextSchema.shape.actions.element
const Proposal = z.strictObject({
  mentions: CaptureContextSchema.shape.mentions,
  actions: z.array(ContextAction.extend({
    task: z.strictObject({
      title: AddTaskInput.shape.title,
      category: CategorySchema,
      duration: AddTaskInput.shape.duration.unwrap().nullable(),
      scheduledDate: z.iso.date().nullable(),
      startTime: AddTaskInput.shape.startTime.unwrap(),
    }),
    links: z.array(ContextAction.shape.links.element.omit({ reason: true })).max(30),
  })).max(100),
})
const jsonSchema = z.toJSONSchema(Proposal)

// In a phrase like "Send him the quote", an earlier person may be the
// antecedent. A person first named later in the dictation cannot be.
const personalReference = /(?:^|[^\p{L}])(?:him|her|them|he|she|they|ihm|ihr|ihn|sie|ihnen|er|לו|לה|להם|להן|איתו|איתה|אותו|אותה|הוא|היא)(?!\p{L})/iu

function reviewProposal(value: unknown, dictation: string, today: string) {
  const { actions, mentions } = Proposal.parse(value)
  for (const mention of mentions) {
    if (!mention.evidence.includes(mention.name)) throw new Error('Unsupported name')
  }

  // Speak saves locally after review. Never create a server-side pending
  // action for this mode or copy proposed business context into task args.
  const pendingActions = actions.map(({ task: { duration, ...task } }) => ({
    id: randomUUID(),
    capability: 'add_task',
    args: {
      ...task,
      ...(duration === null ? {} : { duration }),
      scheduledDate: task.scheduledDate ?? (task.startTime ? today : null),
      calendarRequested: true,
    },
  }))
  const captureContext = {
    speaker: 'self',
    mentions,
    actions: actions.map(({ deadline, links }) => ({
      deadline,
      links: links.map(link => {
        const mention = mentions[link.mentionIndex]
        if (!mention) throw new Error('Unknown mention')
        const direct = link.evidence.includes(mention.name)
        const indirect = mention.kind === 'person' && personalReference.test(link.evidence)
          && dictation.indexOf(mention.evidence) < dictation.lastIndexOf(link.evidence)
        if (!direct && !indirect) throw new Error('Unsupported reference')
        return { ...link, reason: direct ? link.evidence : mention.evidence }
      }),
    })),
  }
  const reply = captureReplySchema(dictation).parse({ pendingActions, captureContext })
  return { ...reply, message: '', toolEvents: [] }
}

export function extractCaptureContext(input: {
  userId: string
  model: string
  dictation: string
  today: string
  localTime: string
}) {
  return Openai.callBillableStructured({
    userId: input.userId,
    endpoint: 'ai-chat',
    model: input.model,
    systemPrompt: captureTasksPrompt(input.today, input.localTime, 'context'),
    userPrompt: input.dictation,
    maxTokens: 3000,
    schemaName: 'capture_actions',
    jsonSchema,
    parser: value => reviewProposal(value, input.dictation, input.today),
  })
}
