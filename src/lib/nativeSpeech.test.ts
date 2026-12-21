import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Capacitor } from '@capacitor/core'
import {
  NativeSpeech, selectNativeSpeech, type NativeSpeechPlugin,
  type NativeSpeechStateEvent, type NativeSpeechTranscriptEvent,
} from './nativeSpeech'

test('only development with explicit test flag selects the test bridge', () => {
  const create = () => ({ ...NativeSpeech })
  assert.equal(selectNativeSpeech(false, 'true', create), NativeSpeech)
  assert.equal(selectNativeSpeech(true, undefined, create), NativeSpeech)
  assert.equal(selectNativeSpeech(true, 'false', create), NativeSpeech)
  assert.notEqual(selectNativeSpeech(true, 'true', create), NativeSpeech)
})

test('native snapshots survive interruptions without accumulating duplicates', async t => {
  // The Node 20 CI runner does not provide a browser navigator.
  if (!('navigator' in globalThis)) {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en-US' } })
    t.after(() => { Reflect.deleteProperty(globalThis, 'navigator') })
  }
  t.mock.method(Capacitor, 'isNativePlatform', () => true)
  t.mock.method(Capacitor, 'getPlatform', () => 'ios')
  const { STTService } = await import('../services/sttService')
  let transcript!: (event: NativeSpeechTranscriptEvent) => void
  let state!: (event: NativeSpeechStateEvent) => void
  const provider: NativeSpeechPlugin = {
    async addListener(name, listener) {
      if (name === 'transcript') transcript = listener as typeof transcript
      else state = listener as typeof state
      return { async remove() {} }
    },
    async getAvailability() { return { available: true } },
    async start() { state({ state: 'listening' }); return { locale: 'en' } },
    async stop() { return { text: 'call Sam' } },
    async cancel() {},
  }
  const service = new STTService(provider)
  const partial = { text: 'call Sa', finalized: 'call', volatile: 'Sa', isFinal: false }
  const final = { text: 'call Sam', finalized: 'call Sam', volatile: '', isFinal: true }
  await service.start()
  transcript(partial)
  transcript(partial)
  assert.equal(service.getState().transcript, 'call')
  assert.equal(service.getState().interimTranscript, 'Sa')
  state({ state: 'idle' })
  state({ state: 'error', message: 'Interrupted' })
  transcript(final)
  assert.equal(service.getState().error, 'Interrupted')
  assert.equal(service.getState().isListening, false)
  assert.equal(service.getState().transcript, 'call')

  await service.start()
  transcript(final)
  transcript(final)
  assert.equal(service.getState().transcript, 'call Sam')
  await service.stop()
  assert.equal(service.getState().error, null)
  assert.equal(service.getState().interimTranscript, '')
  assert.equal(service.getState().transcript, 'call Sam')

  await service.start()
  transcript(partial)
  await service.abort()
  transcript(final)
  assert.equal(service.getState().transcript, '')
  assert.equal(service.getState().interimTranscript, '')
  assert.equal(service.getState().isListening, false)
})
