import { captureTasksPrompt } from '../../src/capture-prompt'

it('lists real dates and stays under the 4000-character message cap', () => {
  const prompt = captureTasksPrompt('2026-12-13', '10:15')
  expect(prompt).toContain('2026-12-13 Sunday (today)')
  expect(prompt).toContain('2027-01-03 Sunday')
  expect(prompt).toContain('"the first of the month" is 2027-01-01, "the end of the month" is 2026-12-31')
  expect(prompt.length).toBeLessThan(4000)
})

it('distinguishes deadlines, negations, ambiguous names and pronouns in context mode', () => {
  const prompt = captureTasksPrompt('2026-12-21', '12:00', 'context')
  expect(prompt).toContain('2026-12-24 Thursday')
  expect(prompt).toContain('Never use it as scheduledDate or startTime')
  expect(prompt).not.toContain('is a day: use it')
  expect(prompt).toContain('Exclude negated or retracted actions')
  expect(prompt).toContain('Omit uncertain links')
  expect(prompt).toContain('Never infer employment or affiliation')
  expect(prompt).toContain('clear earlier antecedent')
})
