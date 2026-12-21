import { readFileSync } from 'node:fs'
import { corpus, score } from './score'

const [split = 'dev', path] = process.argv.slice(2)
if (split !== 'dev' && split !== 'held-out') throw new Error('Use dev or held-out')
const cases = corpus.parse(JSON.parse(readFileSync(new URL('./' + split + '.json', import.meta.url), 'utf8')))

const days = new Map([
  ['today', '2026-12-21'], ['היום', '2026-12-21'], ['heute', '2026-12-21'],
  ['tomorrow', '2026-12-22'], ['מחר', '2026-12-22'], ['morgen', '2026-12-22'],
])

function baseline(text: string) {
  return text.split('.').map(s => s.trim()).filter(Boolean).map(title => {
    const words = title.split(/\s+/)
    const scheduledDate = days.get(words[words.length - 1].toLowerCase()) ?? null
    return { title: scheduledDate && words.length > 1 ? words.slice(0, -1).join(' ') : title, scheduledDate }
  })
}

const predictions = path ? JSON.parse(readFileSync(path, 'utf8'))
  : cases.map(({ id, text }) => ({ id, actions: baseline(text) }))
console.log(JSON.stringify({ split, source: path ?? 'literal baseline', ...score(cases, predictions) }, null, 2))
