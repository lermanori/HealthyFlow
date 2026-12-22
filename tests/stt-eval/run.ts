import { readFileSync } from 'node:fs'
import { compare } from './score'

const read = (path: string | URL) => JSON.parse(readFileSync(path, 'utf8'))
const [path] = process.argv.slice(2)
console.log(JSON.stringify(compare(
  read(new URL('./clips.json', import.meta.url)),
  read(path ?? new URL('./synthetic-results.json', import.meta.url)),
), null, 2))
