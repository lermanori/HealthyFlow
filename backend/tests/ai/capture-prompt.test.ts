import { captureTasksPrompt } from '../../src/capture-prompt'

it('lists real dates and stays under the 4000-character message cap', () => {
  const prompt = captureTasksPrompt('2026-12-13', '10:15')
  expect(prompt).toContain('2026-12-13 Sunday (today)')
  expect(prompt).toContain('2027-01-03 Sunday')
  expect(prompt).toContain('"the first of the month" is 2027-01-01, "the end of the month" is 2026-12-31')
  expect(prompt.length).toBeLessThan(4000)
})
