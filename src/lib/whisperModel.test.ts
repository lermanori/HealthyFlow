import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WHISPER_TEST, whisperModelController, type WhisperModelInfo, type WhisperModelPlugin, type WhisperModelState } from './whisperModel'

function phone(overrides: Partial<WhisperModelPlugin> = {}) {
  let info: WhisperModelInfo = { installed: null, freeBytes: 9e9 }
  let progress: (event: { fraction: number }) => void = () => {}
  const calls: string[] = []
  const states: WhisperModelState[] = []
  const plugin: WhisperModelPlugin = {
    getModel: async () => info,
    installModel: async ({ variant }) => { calls.push(variant); return (info = { ...info, installed: variant }) },
    cancelInstall: async () => { calls.push('cancel') },
    removeModel: async () => (info = { ...info, installed: null }),
    addListener: async (_name, listener) => { progress = listener; return { remove: async () => { calls.push('closed') } } },
    ...overrides,
  }
  return {
    calls, states, controller: whisperModelController(plugin, state => states.push(state)),
    hold: (next: Partial<WhisperModelInfo>) => { info = { ...info, ...next } },
    progress: (fraction: number) => progress({ fraction }),
    get last() { return states.at(-1)! },
  }
}

test('the experiment is off unless a build asks for it', () => assert.equal(WHISPER_TEST, false))

test('opening downloads nothing, and an install reports progress and ends ready', async () => {
  let finish: (info: WhisperModelInfo) => void = () => {}
  const p = phone({ installModel: () => new Promise(resolve => { finish = resolve }) })
  await p.controller.open()
  assert.equal(p.last.phase, 'absent')
  assert.deepEqual(p.calls, [])
  const installing = p.controller.install('small')
  p.progress(0.4)
  assert.deepEqual([p.last.phase, p.last.progress], ['installing', 0.4])
  p.progress(1)
  assert.equal(p.last.progress, null, 'downloaded, now being prepared')
  finish({ installed: 'small', freeBytes: 8e9 })
  await installing
  assert.equal(p.last.phase, 'ready')
  p.progress(0.2)
  assert.equal(p.last.phase, 'ready', 'a late event cannot reopen the install')
  await p.controller.remove()
  assert.equal(p.last.phase, 'absent')
})

test('a full phone is told before any download starts', async () => {
  const p = phone()
  p.hold({ freeBytes: 1e9 })
  await p.controller.open()
  await p.controller.install('small')
  assert.deepEqual(p.calls, [])
  assert.match(p.last.error!, /free space/)
  await p.controller.install('base')
  assert.deepEqual(p.calls, ['base'])
})

test('a stopped or cancelled download is explained and nothing counts as installed', async () => {
  for (const [code, text] of [['whisper_download_failed', /stopped/], ['whisper_cancelled', /cancelled/], ['whisper_storage_full', /free space/]] as const) {
    const p = phone({ installModel: async () => { throw Object.assign(new Error('native'), { code }) } })
    await p.controller.open()
    await p.controller.install('small')
    assert.equal(p.last.phase, 'absent')
    assert.match(p.last.error!, text)
  }
})

test('a failed removal still shows the model, and a failed check never claims there is none', async () => {
  const p = phone({ removeModel: async () => { throw new Error('busy') } })
  p.hold({ installed: 'base' })
  await p.controller.open()
  await p.controller.remove()
  assert.deepEqual([p.last.phase, p.last.info?.installed], ['ready', 'base'])
  assert.match(p.last.error!, /could not be removed/)
  const broken = phone({ getModel: async () => { throw new Error('unreadable') } })
  await broken.controller.open()
  assert.equal(broken.last.phase, 'unavailable')
})

test('a closed screen hears nothing more', async () => {
  const p = phone()
  await p.controller.open()
  const heard = p.states.length
  p.controller.close()
  await p.controller.install('base')
  assert.equal(p.states.length, heard)
  assert.ok(p.calls.includes('closed'))
})
