import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

/**
 * #354: the on-device Whisper experiment. The bridge exists only in the project
 * made by `scripts/build-whisper-test.sh`; no release build contains it.
 */
export const WHISPER_TEST = Boolean(import.meta.env?.DEV) && import.meta.env?.VITE_TEST_NATIVE_SPEECH === 'true'

export type WhisperVariant = 'small' | 'base'
export type WhisperModelInfo = {
  /** The variant that is fully installed and used for dictation. */
  installed: WhisperVariant | null
  /** Room the phone can make, in bytes. */
  freeBytes: number
}

export interface WhisperModelPlugin {
  getModel(): Promise<WhisperModelInfo>
  installModel(options: { variant: WhisperVariant }): Promise<WhisperModelInfo>
  cancelInstall(): Promise<void>
  removeModel(): Promise<WhisperModelInfo>
  addListener(eventName: 'modelProgress', listener: (event: { fraction: number }) => void): Promise<PluginListenerHandle>
}

export const whisperModelPlugin = () => registerPlugin<WhisperModelPlugin>('TestNativeSpeech')

/** Download size, and the room needed while iPhone prepares the model (measured from the published files). */
export const WHISPER_VARIANTS: Record<WhisperVariant, { bytes: number; needs: number }> = {
  small: { bytes: 486_487_465, needs: 1_500_000_000 },
  base: { bytes: 146_719_453, needs: 500_000_000 },
}
export const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`

export type WhisperModelState = {
  phase: 'checking' | 'absent' | 'installing' | 'ready' | 'removing' | 'unavailable'
  info: WhisperModelInfo | null
  /** Null while there is nothing to measure: iPhone is preparing the model. */
  progress: number | null
  error: string | null
}

const ERRORS: Record<string, string> = {
  whisper_storage_full: 'Not enough free space on this iPhone.',
  whisper_download_failed: 'The download stopped. Nothing was installed.',
  whisper_cancelled: 'Download cancelled. Nothing was installed.',
  whisper_prepare_failed: 'The model could not be prepared on this iPhone. It was removed.',
  whisper_remove_failed: 'The model could not be removed. Try again.',
}
const message = (error: unknown, fallback: string) =>
  ERRORS[String((error as { code?: unknown } | null)?.code)] ?? fallback

/** Installs only on request, and after every outcome shows what the phone really holds. */
export function whisperModelController(plugin: WhisperModelPlugin, onChange: (state: WhisperModelState) => void) {
  let state: WhisperModelState = { phase: 'checking', info: null, progress: null, error: null }
  let closed = false
  let listener: PluginListenerHandle | undefined
  function set(next: Partial<WhisperModelState>) {
    state = { ...state, ...next }
    if (!closed) onChange(state)
  }
  const settled = (info: WhisperModelInfo, error: string | null = null) =>
    set({ phase: info.installed ? 'ready' : 'absent', info, progress: null, error })

  async function refresh(error: string | null = null) {
    try {
      settled(await plugin.getModel(), error)
    } catch {
      set({ phase: 'unavailable', info: null, progress: null, error: error ?? 'Could not check the model on this iPhone.' })
    }
  }

  return {
    async open() {
      const handle = await plugin.addListener('modelProgress', ({ fraction }) => {
        if (state.phase === 'installing') set({ progress: fraction < 1 ? Math.max(0, fraction) : null })
      })
      if (closed) return void handle.remove()
      listener = handle
      await refresh()
    },
    refresh: () => refresh(),
    async install(variant: WhisperVariant) {
      if (state.phase !== 'absent' || !state.info) return
      if (state.info.freeBytes < WHISPER_VARIANTS[variant].needs) return set({ error: ERRORS.whisper_storage_full })
      set({ phase: 'installing', progress: 0, error: null })
      try {
        settled(await plugin.installModel({ variant }))
      } catch (error) {
        await refresh(message(error, 'The model could not be installed.'))
      }
    },
    async cancel() {
      if (state.phase !== 'installing') return
      try {
        await plugin.cancelInstall() // install() then reports the cancellation.
      } catch {
        set({ error: 'The download could not be cancelled.' })
      }
    },
    async remove() {
      if (state.phase !== 'ready') return
      set({ phase: 'removing', error: null })
      try {
        settled(await plugin.removeModel())
      } catch (error) {
        await refresh(message(error, ERRORS.whisper_remove_failed))
      }
    },
    close() {
      closed = true
      void listener?.remove()
    },
  }
}
