import { useEffect, useRef, useState } from 'react'
import {
  megabytes, whisperModelController, whisperModelPlugin, WHISPER_VARIANTS,
  type WhisperModelState, type WhisperVariant,
} from '../lib/whisperModel'

/** Internal builds only (#354): choose, install and remove the Whisper model. */
export default function WhisperTestPanel() {
  const [state, setState] = useState<WhisperModelState>({ phase: 'checking', info: null, progress: null, error: null })
  const [variant, setVariant] = useState<WhisperVariant>('small')
  const controller = useRef<ReturnType<typeof whisperModelController>>()
  useEffect(() => {
    const current = whisperModelController(whisperModelPlugin(), setState)
    controller.current = current
    current.open().catch(() => setState({ phase: 'unavailable', info: null, progress: null, error: 'Whisper is not in this build.' }))
    return () => current.close()
  }, [])
  const { phase, info, progress, error } = state

  return (
    <section className="space-y-3 rounded-2xl border border-line bg-card p-4" aria-labelledby="whisper-heading">
      <h2 id="whisper-heading" className="font-semibold text-ink">Whisper dictation · test build</h2>
      <p role="status" className="text-sm text-ink-muted">
        {phase === 'checking' ? 'Checking…'
          : phase === 'ready' ? `Ready · ${info?.installed} · works without a connection`
          : phase === 'installing' ? (progress === null ? 'Preparing the model. This can take a few minutes.' : `Downloading · ${Math.floor(progress * 100)}%`)
          : phase === 'removing' ? 'Removing…'
          : phase === 'absent' ? 'Dictation needs a model. Audio stays on this iPhone and is not saved.'
          : 'Unavailable'}
      </p>
      {phase === 'installing' && progress !== null && <progress className="w-full" max={1} value={progress} aria-label="Download progress" />}
      {phase === 'absent' && (
        <>
          <select aria-label="Whisper model" className="input-field min-h-11 w-full" value={variant} onChange={event => setVariant(event.target.value as WhisperVariant)}>
            {(['small', 'base'] as const).map(name => <option key={name} value={name}>{name} · {megabytes(WHISPER_VARIANTS[name].bytes)}</option>)}
          </select>
          <p className="text-sm text-ink-muted">Downloads {megabytes(WHISPER_VARIANTS[variant].bytes)} from Hugging Face. Wi-Fi is best.</p>
          <button type="button" className="btn-primary min-h-11 w-full px-3" onClick={() => void controller.current?.install(variant)}>
            Download {megabytes(WHISPER_VARIANTS[variant].bytes)}
          </button>
        </>
      )}
      {phase === 'installing' && <button type="button" className="btn-secondary min-h-11 px-3" onClick={() => void controller.current?.cancel()}>Cancel</button>}
      {phase === 'ready' && <button type="button" className="btn-secondary min-h-11 px-3" onClick={() => void controller.current?.remove()}>Remove model</button>}
      {phase === 'unavailable' && <button type="button" className="btn-secondary min-h-11 px-3" onClick={() => void controller.current?.refresh()}>Retry</button>}
      {error && <p role="alert" className="text-sm text-state-danger">{error}</p>}
    </section>
  )
}
