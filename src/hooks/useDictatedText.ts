import { Dispatch, SetStateAction, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useSTT } from './useSTT'
import { isNativeIOS } from '../lib/native'

const DICTATION_LANGUAGE_KEY = 'healthyflow:dictation-language'
export const DICTATION_LANGUAGES = [
  { value: 'en-US', label: 'English (US)' },
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'de-DE', label: 'Deutsch' },
  { value: 'fr-FR', label: 'Français' },
  { value: 'es-ES', label: 'Español' },
  { value: 'it-IT', label: 'Italiano' },
  { value: 'pt-BR', label: 'Português (Brasil)' },
  { value: 'nl-NL', label: 'Nederlands' },
  { value: 'sv-SE', label: 'Svenska' },
  { value: 'da-DK', label: 'Dansk' },
  { value: 'nb-NO', label: 'Norsk' },
  { value: 'fi-FI', label: 'Suomi' },
  { value: 'pl-PL', label: 'Polski' },
  { value: 'he-IL', label: 'עברית' },
  { value: '', label: 'Same as iPhone' },
]

export function useDictationLanguage() {
  const [language, setLanguage] = useState(() => {
    const stored = localStorage.getItem(DICTATION_LANGUAGE_KEY)
    return DICTATION_LANGUAGES.find((option) => option.value === stored)?.value ?? 'en-US'
  })

  function chooseLanguage(value: string) {
    if (!DICTATION_LANGUAGES.some((option) => option.value === value)) return
    localStorage.setItem(DICTATION_LANGUAGE_KEY, value)
    setLanguage(value)
  }

  return [language, chooseLanguage] as const
}

interface UseDictatedTextOptions {
  text: string
  setText: Dispatch<SetStateAction<string>>
  disabled?: boolean
  language?: string
}

export function useDictatedText({ text, setText, disabled = false, language }: UseDictatedTextOptions) {
  const dictatedBaseTextRef = useRef('')
  const {
    isListening,
    isPreparing,
    isSupported,
    transcript,
    interimTranscript,
    error,
    statusMessage,
    startListening,
    stopListening,
    clearTranscript,
  } = useSTT()

  useEffect(() => {
    const dictatedText = [transcript.trim(), interimTranscript.trim()].filter(Boolean).join(' ')
    if (!dictatedText) return

    setText([dictatedBaseTextRef.current, dictatedText.trim()].filter(Boolean).join(' '))
  }, [interimTranscript, setText, transcript])

  const toggleDictation = () => {
    if (disabled) return
    if (!isSupported) {
      toast.error(
        isNativeIOS
          ? "Apple's on-device transcription is unavailable for this device or language."
          : 'Dictation is not supported in this browser',
      )
      return
    }
    if (isListening) {
      void stopListening()
      return
    }

    if (isPreparing) return

    dictatedBaseTextRef.current = text.trim()
    clearTranscript()
    void startListening({
      language: language || navigator.language || 'en-US',
      continuous: false,
      interimResults: true,
      maxAlternatives: 1,
    })
  }

  return {
    isListening,
    isPreparing,
    isDictationSupported: isSupported,
    dictationError: error,
    dictationStatus: statusMessage,
    toggleDictation,
    clearTranscript,
  }
}
