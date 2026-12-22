import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { contextMatches, knownContexts, openQuestion, outstanding, sameName } from './contextIndex'
import { completeLocalTask, createLocalTask, deleteLocalTask, unlinkContext } from './local/day'
import { loadLocalDatabase, localId, memoryDriver, resetLocalStore, setLocalStoreDriver, type CaptureSource } from './local/store'
import { newSpeakCapture, resolveContext, type SpeakRow } from './speak'

const owner = 'guest'
type Link = NonNullable<CaptureSource['context']>['links'][number]
const evidence = { start: 0, length: 4 }
const link = (kind: Link['kind'], name: string, entityId = localId()): Link => ({
  entityId, kind, name, role: kind === 'person' ? 'contact' : 'subject', corrected: false, mention: evidence, evidence,
} as Link)
const add = (title: string, links: Link[], userId = owner) => createLocalTask(userId, {
  title, type: 'task', category: 'work',
}, { owner: userId, captureId: newSpeakCapture(userId).captureId, rowId: 'a', context: { confirmed: true, links, deadline: null } })
const known = async (userId = owner) => knownContexts(await loadLocalDatabase(userId))

beforeEach(() => {
  setLocalStoreDriver(memoryDriver())
  resetLocalStore()
})

test('a name is explained by the earlier task and what it named', async () => {
  const yossi = link('person', 'יוסי')
  const task = await add('לשלוח הצעה', [yossi, link('project', 'הרצליה')])
  const [entry] = contextMatches(await known(), { kind: 'person', name: 'יוסי כהן' })
  assert.equal(entry.id, yossi.entityId)
  assert.deepEqual(entry.source, { taskId: task.id, title: 'לשלוח הצעה', createdAt: task.created_at })
  assert.deepEqual(entry.alongside, ['הרצליה'])
})

test('namesakes stay apart, and every approved alias finds its own person', async () => {
  const first = link('person', 'Yossi Cohen')
  const second = link('person', 'Yossi Levi')
  await add('Quote', [first])
  await add('Order', [second])
  await add('Invoice', [link('person', 'Joe', first.entityId)])
  const all = await known()
  const ids = (name: string) => contextMatches(all, { kind: 'person', name }).map(entry => entry.id).sort()
  assert.deepEqual(ids('Yossi'), [first.entityId, second.entityId].sort())
  assert.deepEqual(ids('joe'), [first.entityId])
  assert.deepEqual(contextMatches(all, { kind: 'project', name: 'Yossi' }), [])
})

test('names compare by whole words, without accents or case', () => {
  assert.ok(sameName('MÜLLER', 'Jörg Müller'))
  assert.ok(!sameName('Dan', 'Danny'))
  assert.ok(!sameName('Yossi Cohen', 'Yossi Levi'))
  assert.ok(!sameName('', 'Dan'))
})

test('only this owner’s live, approved links are known', async () => {
  await add('Other', [link('person', 'Dana')], 'someone-else')
  const task = await add('Mine', [link('person', 'Maya')])
  assert.deepEqual((await known()).map(entry => entry.name), ['Maya'])
  await deleteLocalTask(owner, task.id)
  assert.deepEqual(await known(), [])
})

test('unlinking keeps the task and stops the name being offered', async () => {
  const maya = link('person', 'Maya')
  const atlas = link('project', 'Atlas')
  const task = await add('Mine', [maya, atlas])
  await unlinkContext(owner, task.id, maya.entityId)
  resetLocalStore()
  assert.deepEqual((await known()).map(entry => entry.name), ['Atlas'])
  await unlinkContext(owner, task.id, atlas.entityId)
  const day = await loadLocalDatabase(owner)
  assert.deepEqual(day.tasks.map(row => row.id), [task.id])
  assert.equal(day.captureLinks.length, 1)
  assert.equal(day.captureLinks[0].context, undefined)
})

test('one answer covers every unsaved task that shares the mention, and can be taken back', () => {
  const shared = link('project', 'Atlas')
  const row = (id: string, savedId?: string): SpeakRow => ({
    id, title: id, date: '', time: '', category: 'work', suggested: false, savedId,
    context: { links: [shared], deadline: null },
  } as SpeakRow)
  const earlier = localId()
  const same = resolveContext([row('a'), row('b'), row('saved', localId())], shared.entityId, earlier)
  assert.deepEqual(same.map(item => item.context!.links[0].entityId), [earlier, earlier, shared.entityId])
  const different = resolveContext(same, earlier, null)
  const [a, b] = different.map(item => item.context!.links[0])
  assert.notEqual(a.entityId, earlier)
  assert.equal(a.entityId, b.entityId)
  assert.equal(a.separate, true)
})

test('open work is found directly and through a linked project, each with its reason', async () => {
  const alpha = link('company', 'אלפא')
  const site = link('project', 'הרצליה')
  const quote = await add('לשלוח הצעה', [link('person', 'יוסי'), alpha, site])
  const costs = await add('לברר עלויות', [link('person', 'דני'), site])
  await add('לא קשור', [link('person', 'דני')])
  const list = async () => outstanding(await loadLocalDatabase(owner), alpha.entityId)
  assert.deepEqual((await list()).map(({ taskId, via }) => [taskId, via]), [
    [quote.id, null],
    [costs.id, { project: 'הרצליה', source: { taskId: quote.id, title: 'לשלוח הצעה', createdAt: quote.created_at } }],
  ])
  // Finished work leaves the list, yet still explains why the project is related.
  await completeLocalTask(owner, quote.id)
  assert.deepEqual((await list()).map(item => item.taskId), [costs.id])
  await completeLocalTask(owner, costs.id)
  assert.deepEqual(await list(), [])
})

test('a shared person never carries work from one company to another', async () => {
  const dani = link('person', 'Dani')
  const alpha = link('company', 'Alpha')
  await add('For Alpha', [dani, alpha])
  await add('For Beta', [dani, link('company', 'Beta')])
  assert.deepEqual(outstanding(await loadLocalDatabase(owner), alpha.entityId).map(item => item.title), ['For Alpha'])
})

test('a question about open work is recognised, and a task never is', () => {
  for (const [text, name] of [
    ['מה נשאר פתוח מול אלפא?', 'אלפא'],
    ['מה עוד פתוח עם יוסי כהן', 'יוסי כהן'],
    ['מה פתוח בפרויקט הרצליה?', 'הרצליה'],
    ['What’s still open with Alpha?', 'Alpha'],
    ['what is outstanding for the Harbor project', 'Harbor'],
    ['Was ist bei Müller noch offen?', 'Müller'],
    ['Was ist noch offen mit Alpha?', 'Alpha'],
  ]) assert.equal(openQuestion(text), name, text)
  for (const text of [
    'לברר מה נשאר פתוח מול אלפא', 'מה נשאר פתוח מול אלפא? ולשלוח להם הצעה', 'Call Alpha',
    'Ask Dana what is open with Alpha', 'What is open with Alpha and call Dana tomorrow', 'מה פתוח?',
    'מה נשאר פתוח מול אלפא ולהתקשר לדני',
  ]) assert.equal(openQuestion(text), null, text)
})
