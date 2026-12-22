import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import { ArrowRight, CalendarCheck, Check, History as HistoryIcon, Loader2, Mic, Settings, Square, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import AiConsentDialog from '../components/AiConsentDialog'
import PaywallSheet from '../components/PaywallSheet'
import { readRememberedSessionUser } from '../lib/session'
import { transcripts, TRANSCRIPTS_CHANGED } from '../lib/local/transcripts'
import { analytics } from '../lib/analytics'
import type { PaywallTrigger } from '../lib/analytics/types'
import { purchasesAvailable } from '../lib/purchases'
import { paywallMoment, paywallSeenKey, type PaywallMoment } from '../utils/paywall'
import { useDictatedText, useDictationLanguage } from '../hooks/useDictatedText'
import { deviceCalendarService } from '../lib/deviceCalendar'
import { capturedTask } from '../lib/local/day'
import { localDayUser } from '../lib/local/services'
import { loadLocalDatabase, localId } from '../lib/local/store'
import { isNativeIOS } from '../lib/native'
import {
  clockMinutes,
  loadSpeakReview,
  newSpeakCapture,
  nextFreeSlot,
  saveReviewedTasks,
  slotSearchDates,
  SLOT_MINUTES,
  storeSpeakReview,
  whenLabel,
  type BusyTime,
  type SpeakRow,
} from '../lib/speak'
import {
  aiConsentService,
  aiService,
  calendarService,
  creditsService,
  CALENDAR_INBOX_QUERY_KEY,
  DAY_SUMMARY_QUERY_KEY,
  taskService,
  type AiConsentStatus,
  type Task,
} from '../services/api'

const MODEL = 'gpt-5.4-mini'
const SYNC_WAIT_MS = 10_000

type Row = SpeakRow

type Phase = 'restoring' | 'speak' | 'thinking' | 'review' | 'saving' | 'done'

function errorText(error: unknown, fallback: string) {
  const response = (error as { response?: { data?: { error?: string } } })?.response
  return response?.data?.error ?? (error instanceof Error ? error.message : fallback)
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

function rowsFrom(actions: Array<{ id: string; capability: string; args: Record<string, unknown> }>): Row[] {
  return actions.filter((action) => action.capability === 'add_task').map(({ args }) => {
    const time = text(args.startTime).slice(0, 5)
    return {
      id: localId(),
      title: text(args.title),
      date: text(args.scheduledDate) || (time ? format(new Date(), 'yyyy-MM-dd') : ''),
      time,
      category: (text(args.category) || 'personal') as Task['category'],
      duration: typeof args.duration === 'number' ? args.duration : undefined,
      suggested: false,
    }
  })
}

/** Only a day whose calendar was really read can offer a free time. */
async function withSuggestions(rows: Row[]): Promise<Row[]> {
  if (rows.every((row) => row.date)) return rows
  const now = new Date()
  const busy = new Map<string, BusyTime[]>()
  await Promise.all(slotSearchDates(now).map(async (date) => {
    const day = await calendarService.getDay(date)
    if (!day.sources.some((source) => source.state === 'connected')
      || day.sources.some((source) => source.state === 'unavailable')) return
    busy.set(date, [
      ...day.events.flatMap((event) => {
        if (event.allDay || !event.localStartTime) return []
        const start = clockMinutes(event.localStartTime)
        const end = event.localEndTime ? clockMinutes(event.localEndTime) : start + SLOT_MINUTES
        return [{ start, end: end > start ? end : 24 * 60 }]
      }),
      ...rows.filter((row) => row.date === date && row.time).map((row) => {
        const start = clockMinutes(row.time)
        return { start, end: start + (row.duration ?? SLOT_MINUTES) }
      }),
    ])
  }))
  return rows.map((row) => {
    if (row.date) return row
    const slot = nextFreeSlot(busy, now)
    if (!slot) return row
    const start = clockMinutes(slot.time)
    busy.get(slot.date)!.push({ start, end: start + SLOT_MINUTES })
    return { ...row, date: slot.date, time: slot.time, suggested: true }
  })
}

export default function SpeakPage() {
  const { user } = useAuth()
  return user ? <SpeakSession key={user.id} owner={user.id} /> : null
}

function SpeakSession({ owner }: { owner: string }) {
  const queryClient = useQueryClient()
  const [language] = useDictationLanguage()
  const { isDemoSession } = useAuth()
  const [keepText, setKeepText] = useState(false)
  const [initial, setInitial] = useState(() => loadSpeakReview(localStorage, owner))
  const [capture, setCapture] = useState(() => initial
    ? { owner, captureId: initial.captureId, timezone: initial.timezone }
    : newSpeakCapture(owner))
  const [phase, setPhase] = useState<Phase>(() => {
    if (!initial?.rows.length) return 'speak'
    return localDayUser() === owner ? 'restoring' : 'review'
  })
  const [restoreAttempt, setRestoreAttempt] = useState(0)
  const saving = useRef(false)
  const [draft, setDraft] = useState(initial?.rows.some(row => row.savedId) ? '' : initial?.draft ?? '')
  const [rows, setRows] = useState<Row[]>(initial?.rows ?? [])
  const [editing, setEditing] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [calendarReady, setCalendarReady] = useState(true)
  const [consent, setConsent] = useState<AiConsentStatus['disclosure'] | null>(null)
  const [consentPending, setConsentPending] = useState(false)
  const [consentError, setConsentError] = useState<string | null>(null)
  const [syncGaveUp, setSyncGaveUp] = useState(false)
  const request = useRef<AbortController | null>(null)
  const [paywall, setPaywall] = useState<{ trigger: PaywallTrigger; moment: PaywallMoment | null } | null>(null)
  const dictated = useRef(false)
  const calendarReported = useRef(false)
  const { isListening, isPreparing, dictationError, dictationStatus, toggleDictation, clearTranscript } = useDictatedText({
    text: draft,
    setText: setDraft,
    disabled: phase !== 'speak',
    language,
  })

  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      request.current?.abort()
    }
  }, [])

  // A task can reach disk before its savedId reaches the review. Reconcile
  // before offering edits or another Add, without asking for calendar access.
  useEffect(() => {
    if (phase !== 'restoring' || !initial) return
    let cancelled = false
    setNotice(null)
    loadLocalDatabase(owner).then(database => {
      if (cancelled || localDayUser() !== owner) return
      const restored = initial.rows.map(row => {
        if (row.savedId) return row
        try {
          const task = capturedTask(database, { owner, captureId: initial.captureId, rowId: row.id })
          return task ? { ...row, savedId: task.id, error: undefined } : row
        } catch (error) {
          return { ...row, error: errorText(error, 'Could not recover this task.') }
        }
      })
      // A previous build could leave a full draft behind after a partial save.
      if (restored.some(row => row.savedId)) {
        setDraft('')
        clearTranscript()
        setInitial(null)
      }
      setRows(restored)
      setPhase(restored.every(row => row.savedId) ? 'done' : 'review')
    }).catch(error => {
      if (!cancelled) setNotice(errorText(error, 'Could not check saved tasks.'))
    })
    return () => { cancelled = true }
  }, [initial, owner, phase, restoreAttempt, clearTranscript])

  // What was said and the unsaved list outlive this screen and a restart (#335).
  const hasStoredDraft = useRef(Boolean(initial))
  useEffect(() => {
    if (phase === 'restoring' || readRememberedSessionUser()?.id !== owner) return
    const kept = phase === 'review' || phase === 'saving' ? { draft, rows }
      : phase !== 'done' && draft.trim() ? { draft, rows: [] }
      : null
    if (!kept && !hasStoredDraft.current) return
    if (!kept && phase === 'speak') setCapture(newSpeakCapture(owner))
    hasStoredDraft.current = Boolean(kept)
    storeSpeakReview(localStorage, owner, kept && { ...capture, ...kept })
  }, [owner, capture, phase, draft, rows])

  // Known from the Add itself: on the iPhone, a refused calendar is not waited for.
  const awaitingAccess = isNativeIOS && phase === 'done' && !calendarReady
  const inbox = useQuery({
    queryKey: CALENDAR_INBOX_QUERY_KEY,
    queryFn: taskService.getCalendarInbox,
    enabled: phase === 'done',
    refetchInterval: syncGaveUp || awaitingAccess ? false : 800,
  })
  const saved = rows.filter((row) => row.savedId)
  const waiting = inbox.data
    ? saved.filter((row) => inbox.data.some((task) => task.id === row.savedId && task.calendarRequested)).length
    : saved.length
  // Only the iPhone can confirm a calendar write; elsewhere the claim stays "saved".
  const inCalendar = isNativeIOS && phase === 'done' && inbox.isSuccess && inbox.isFetchedAfterMount && waiting === 0

  useEffect(() => {
    if (phase !== 'done' || calendarReported.current || !(inCalendar || syncGaveUp)) return
    calendarReported.current = true
    analytics.capture('capture_in_calendar', { item_count: saved.length, confirmed: inCalendar })
  }, [phase, inCalendar, syncGaveUp, saved.length])

  async function readSummary() {
    return queryClient.fetchQuery({ queryKey: ['credits-summary'], queryFn: creditsService.getSummary, staleTime: 0 })
  }

  /** Offers Premium once the free package is 80% used. Only where Apple purchase exists. */
  async function offerPremiumIfDue() {
    if (!purchasesAvailable) return
    try {
      const moment = paywallMoment(await readSummary())
      if (!moment) return
      const key = paywallSeenKey(moment)
      if (localStorage.getItem(key)) return
      localStorage.setItem(key, '1')
      setPaywall({ trigger: 'usage_80', moment })
    } catch (error) {
      console.error('Usage could not be read for the Premium offer:', error)
    }
  }

  async function offerPremiumWhenOut() {
    let moment: PaywallMoment | null = null
    try {
      moment = paywallMoment(await readSummary())
    } catch (error) {
      console.error('Usage could not be read for the Premium offer:', error)
    }
    setPaywall({ trigger: 'exhausted', moment })
  }

  useEffect(() => {
    if (phase !== 'done') return
    const timer = setTimeout(() => setSyncGaveUp(true), SYNC_WAIT_MS)
    return () => clearTimeout(timer)
  }, [phase])

  async function findTasks() {
    if (!active.current) return
    const controller = new AbortController()
    request.current = controller
    setPhase('thinking')
    setNotice(null)
    try {
      const response = await aiService.chat(
        [{ role: 'user', content: draft.trim() }],
        MODEL,
        undefined,
        { captureTasks: true, signal: controller.signal },
      )
      const found = rowsFrom(response.pendingActions)
      if (found.length === 0) {
        analytics.capture('capture_empty')
        setNotice('I didn’t hear anything to put in your calendar.')
        setPhase('speak')
        return
      }
      const connected = !isNativeIOS || (await deviceCalendarService.authorization()).status === 'full_access'
      const ready = await withSuggestions(found)
      if (controller.signal.aborted) {
        setPhase('speak')
        return
      }
      analytics.capture('capture_reviewed', { item_count: ready.length })
      setCalendarReady(connected)
      setRows(ready)
      setEditing(null)
      setPhase('review')
    } catch (error) {
      if (!controller.signal.aborted) {
        const code = (error as { response?: { data?: { code?: unknown } } })?.response?.data?.code
        analytics.capture('capture_failed', { code: typeof code === 'string' ? code : 'unknown' })
        setNotice(errorText(error, 'That didn’t work. Your words are still here.'))
        if (code === 'insufficient_credits' && purchasesAvailable) void offerPremiumWhenOut()
      }
      setPhase('speak')
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!draft.trim() || isListening || isPreparing || phase !== 'speak') return
    analytics.capture('capture_submitted', { source: dictated.current ? 'dictation' : 'typed' })
    setPhase('thinking')
    setNotice(null)
    try {
      const status = await aiConsentService.getStatus()
      if (status.state === 'accepted') return void await findTasks()
      setConsentError(null)
      setConsent(status.disclosure)
    } catch (error) {
      setNotice(errorText(error, 'AI permission could not be checked. Nothing was sent.'))
    }
    setPhase('speak')
  }

  async function decideConsent(decision: 'accepted' | 'declined') {
    if (!consent) return
    setConsentPending(true)
    try {
      await aiConsentService.decide(consent.version, decision)
      setConsent(null)
      if (decision === 'accepted') void findTasks()
    } catch (error) {
      setConsentError(errorText(error, 'Your choice could not be saved.'))
    } finally {
      setConsentPending(false)
    }
  }

  async function connectCalendar() {
    try {
      const { status } = await deviceCalendarService.authorization()
      const result = status === 'not_determined' ? await deviceCalendarService.requestFullAccess() : { status }
      if (result.status !== 'full_access') {
        setNotice('HealthyFlow needs calendar access. You can turn it on in Settings.')
        return false
      }
      setCalendarReady(true)
      setNotice(null)
      return true
    } catch (error) {
      setNotice(errorText(error, 'Your calendar could not be reached.'))
      return false
    }
  }

  async function connectFromReview() {
    if (!await connectCalendar()) return
    try {
      setRows(await withSuggestions(rows))
    } catch (error) {
      setNotice(errorText(error, 'Your calendar could not be read.'))
    }
  }

  /** Saves the list even when the calendar says no: the tasks then wait for it in HealthyFlow (#335). */
  async function addToCalendar() {
    if (saving.current || phase !== 'review') return
    saving.current = true
    try {
      await saveList()
    } finally {
      saving.current = false
    }
  }

  async function saveList() {
    if (readRememberedSessionUser()?.id !== owner) {
      setNotice('Review closed. Open it again to continue.')
      return
    }
    // Scrub synchronously before even requesting Calendar. A crash or partial
    // save can resume the exact rows, without retaining or re-saving the words.
    try {
      storeSpeakReview(localStorage, owner, { ...capture, draft: '', rows })
    } catch {
      setNotice('Could not clear your draft. Free up space and try again.')
      return
    }
    setInitial(null)
    setDraft('')
    clearTranscript()
    setKeepText(false)
    setEditing(null)
    setPhase('saving')
    if (keepText && draft.trim() && !isDemoSession && localDayUser() === owner) {
      try {
        await transcripts.keep({ ...capture, draft })
        window.dispatchEvent(new Event(TRANSCRIPTS_CHANGED))
      } catch {
        toast.error('Could not keep the transcript. Saving tasks only.')
      }
      if (!active.current || readRememberedSessionUser()?.id !== owner) return
    }
    const { rows: next, calendarConnected } = await saveReviewedTasks(rows, {
      connectCalendar: async () => !isNativeIOS || await connectCalendar(),
      save: async (row) => {
        if (!active.current) throw new Error('Review closed')
        return (await taskService.addTask({
          title: row.title.trim(),
          type: 'task',
          category: row.category,
          duration: row.duration,
          startTime: row.time || null,
          scheduledDate: row.date,
          calendarRequested: true,
        }, 'ai_parse', { owner, captureId: capture.captureId, rowId: row.id })).id
      },
      failed: (error) => errorText(error, 'Not saved. Try again.'),
    })
    if (!active.current) return
    setRows(next)
    setCalendarReady(calendarConnected)
    void queryClient.invalidateQueries({ queryKey: DAY_SUMMARY_QUERY_KEY })
    await queryClient.invalidateQueries({ queryKey: CALENDAR_INBOX_QUERY_KEY })
    setSyncGaveUp(false)
    const allSaved = next.every((row) => row.savedId)
    if (allSaved) {
      calendarReported.current = false
      setNotice(null)
      analytics.capture('capture_added', { item_count: next.length })
      void offerPremiumIfDue()
    }
    setPhase(allSaved ? 'done' : 'review')
  }

  function startOver() {
    dictated.current = false
    setKeepText(false)
    clearTranscript()
    setCapture(newSpeakCapture(owner))
    setDraft('')
    setRows([])
    setNotice(null)
    setPhase('speak')
  }

  const patch = (id: string, change: Partial<Row>) =>
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...change } : row))

  function remove(id: string) {
    const next = rows.filter((row) => row.id !== id)
    setRows(next)
    if (next.length === 0) {
      setKeepText(false)
      setPhase('speak')
    } else if (next.every((row) => row.savedId)) setPhase('done')
  }

  const unsaved = rows.filter((row) => !row.savedId)
  const canAdd = unsaved.length > 0 && unsaved.every((row) => row.date && row.title.trim())
  const reviewing = phase === 'review' || phase === 'saving'

  return (
    <section className="mx-auto flex h-full w-full max-w-lg flex-col px-5" aria-label="Speak">
      <header className="flex h-14 flex-none items-center justify-between">
        <span className="text-base font-semibold tracking-tight text-ink">HealthyFlow</span>
        <div className="-mr-2 flex items-center">
          <Link to="/history" aria-label="History" className="flex h-11 w-11 items-center justify-center rounded-full text-ink-muted hover:text-ink">
            <HistoryIcon className="h-5 w-5" aria-hidden="true" />
          </Link>
          <Link to="/settings" aria-label="Settings" className="flex h-11 w-11 items-center justify-center rounded-full text-ink-muted hover:text-ink">
            <Settings className="h-5 w-5" aria-hidden="true" />
          </Link>
        </div>
      </header>

      {notice && <p role="alert" className="mb-2 flex-none rounded-2xl border border-line bg-card px-4 py-3 text-sm text-ink">{notice}</p>}

      {phase === 'restoring' && (notice
        ? <button type="button" className="btn-primary" onClick={() => setRestoreAttempt(n => n + 1)}>Try again</button>
        : <p role="status">Checking saved tasks…</p>)}

      {(phase === 'speak' || phase === 'thinking') && (
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col pb-6">
          <h1 className="flex-none pt-3 text-[2rem] font-semibold leading-tight tracking-tight text-ink">
            {phase === 'thinking' ? 'Sorting it out…' : isListening ? 'I’m listening.' : 'What did you just promise?'}
          </h1>
          <textarea
            aria-label="What you need to do"
            data-demo-id="talk-input"
            dir="auto"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            disabled={phase === 'thinking' || isListening}
            placeholder="Call Dana tomorrow at ten, send Tom the quote by Thursday, and book the venue."
            className="mt-4 min-h-0 w-full flex-1 resize-none bg-transparent text-xl leading-8 text-ink outline-none placeholder:text-ink-muted/60 disabled:opacity-100"
          />
          {(dictationError || dictationStatus) && (
            <p role={dictationError ? 'alert' : 'status'} className={`mb-3 text-center text-sm ${dictationError ? 'text-state-danger' : 'text-ink-muted'}`}>
              {dictationError || dictationStatus}
            </p>
          )}
          <div className="relative flex flex-none items-center justify-center pt-3">
            {phase === 'thinking' ? (
              <div role="status" className="flex h-24 items-center gap-4">
                <Loader2 className="h-8 w-8 animate-spin text-accent" aria-hidden="true" />
                <button type="button" onClick={() => request.current?.abort()} className="min-h-11 px-3 text-sm font-medium text-ink-muted">Cancel</button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => { dictated.current = true; void toggleDictation() }}
                disabled={isPreparing}
                aria-label={isPreparing ? 'Getting ready' : isListening ? 'Stop' : 'Speak'}
                aria-pressed={isListening}
                className={`flex h-24 w-24 items-center justify-center rounded-full bg-action text-on-action shadow-overlay transition-transform active:scale-95 disabled:opacity-50 ${isListening ? 'talk-capture-mic-listening' : ''}`}
              >
                {isListening ? <Square size={30} aria-hidden="true" /> : <Mic size={36} aria-hidden="true" />}
              </button>
            )}
            {phase === 'speak' && draft.trim() && !isListening && (
              <button type="submit" disabled={isPreparing} aria-label="Continue" className="absolute right-0 flex h-14 w-14 items-center justify-center rounded-full bg-ink text-page shadow-section disabled:opacity-50">
                <ArrowRight className="h-6 w-6" aria-hidden="true" />
              </button>
            )}
          </div>
        </form>
      )}

      {reviewing && (
        <div className="flex min-h-0 flex-1 flex-col pb-6">
          <h1 className="flex-none pb-4 pt-3 text-[2rem] font-semibold leading-tight tracking-tight text-ink">
            {rows.length === 1 ? 'One thing.' : `${rows.length} things.`}
          </h1>
          {!calendarReady && (
            <button type="button" disabled={phase === 'saving'} onClick={() => void connectFromReview()} className="mb-3 flex-none rounded-2xl border border-accent/40 bg-accent/10 px-4 py-3 text-left text-sm font-medium text-ink">
              Connect your calendar to get suggested times
            </button>
          )}
          <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto overscroll-contain" aria-label="Your list">
            {rows.map((row) => (
              <li key={row.id} className="py-3">
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    disabled={phase === 'saving' || Boolean(row.savedId)}
                    aria-expanded={editing === row.id}
                    onClick={() => setEditing(editing === row.id ? null : row.id)}
                    className="min-w-0 flex-1 py-1 text-left"
                  >
                    <span dir="auto" className="block break-words text-lg font-medium leading-6 text-ink">{row.title || 'Untitled'}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
                      <span className={row.date ? '' : 'font-medium text-state-warning'}>{whenLabel(row)}</span>
                      {row.suggested && <span className="rounded-full bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent">Suggested</span>}
                      {row.savedId && <span className="text-xs font-medium text-state-success">Saved</span>}
                    </span>
                  </button>
                  {!row.savedId && (
                    <button type="button" disabled={phase === 'saving'} onClick={() => remove(row.id)} aria-label={`Remove ${row.title}`} className="flex h-11 w-11 flex-none items-center justify-center rounded-full text-ink-muted hover:text-state-danger">
                      <X className="h-5 w-5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                {row.error && <p role="alert" className="mt-1 text-sm text-state-danger">{row.error}</p>}
                {editing === row.id && (
                  <div className="mt-3 space-y-2 rounded-2xl bg-sunken p-3">
                    <input aria-label="Title" dir="auto" className="input-field min-h-11 w-full" maxLength={200} value={row.title} onChange={(event) => patch(row.id, { title: event.target.value })} />
                    <div className="flex gap-2">
                      <input aria-label="Date" type="date" className="input-field min-h-11 min-w-0 flex-1" value={row.date} onChange={(event) => patch(row.id, { date: event.target.value, suggested: false })} />
                      <input aria-label="Time" type="time" className="input-field min-h-11 min-w-0 flex-1" value={row.time} onChange={(event) => patch(row.id, { time: event.target.value, suggested: false })} />
                    </div>
                    <div className="flex justify-between">
                      <button type="button" disabled={!row.time} onClick={() => patch(row.id, { time: '', suggested: false })} className="min-h-11 px-2 text-sm font-medium text-ink-muted disabled:opacity-40">Make it all day</button>
                      <button type="button" onClick={() => setEditing(null)} className="min-h-11 px-2 text-sm font-semibold text-accent">Done</button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {draft.trim() && !isDemoSession && localDayUser() === owner && (
            <label className="mt-2 flex min-h-11 items-center gap-3 text-sm text-ink">
              <input type="checkbox" className="h-5 w-5 shrink-0 accent-accent" checked={keepText}
                disabled={phase === 'saving'} onChange={event => setKeepText(event.target.checked)} />
              Keep this transcript on this device for 30 days
            </label>
          )}
          <button type="button" onClick={() => void addToCalendar()} disabled={!canAdd || phase === 'saving'} className="btn-primary mt-4 min-h-14 w-full flex-none text-base font-semibold disabled:opacity-50">
            {phase === 'saving' ? 'Adding…' : `Add ${unsaved.length} to calendar`}
          </button>
          <button type="button" onClick={() => { setKeepText(false); setPhase('speak') }} disabled={phase === 'saving' || saved.length > 0 || !draft} className="mt-1 min-h-11 flex-none text-sm font-medium text-ink-muted disabled:invisible">
            Back to what I said
          </button>
        </div>
      )}

      {phase === 'done' && (
        <div className="flex min-h-0 flex-1 flex-col pb-6">
          <div className="flex-none pt-6" role="status">
            <span className={`grid h-14 w-14 place-items-center rounded-full ${inCalendar ? 'bg-state-success/15 text-state-success' : 'bg-sunken text-ink-muted'}`}>
              {inCalendar ? <Check className="h-7 w-7" aria-hidden="true" />
                : syncGaveUp || awaitingAccess ? <CalendarCheck className="h-7 w-7" aria-hidden="true" />
                : <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />}
            </span>
            <h1 className="mt-4 text-[2rem] font-semibold leading-tight tracking-tight text-ink">
              {inCalendar ? `${saved.length} in your calendar.` : syncGaveUp || awaitingAccess ? `${saved.length} saved.` : 'Adding to your calendar…'}
            </h1>
            {!inCalendar && awaitingAccess && (
              <p className="mt-2 text-sm text-ink-muted">
                They’re safe in HealthyFlow and go to your calendar once it’s connected.{' '}
                <Link to="/settings" className="font-semibold text-accent underline underline-offset-2">Connect your calendar</Link>
              </p>
            )}
            {!inCalendar && !awaitingAccess && syncGaveUp && <p className="mt-2 text-sm text-ink-muted">They’re safe in HealthyFlow, but I couldn’t confirm all of them reached your calendar yet.</p>}
          </div>
          <ul className="mt-6 min-h-0 flex-1 divide-y divide-line overflow-y-auto">
            {saved.map((row) => (
              <li key={row.id} className="py-3">
                <span dir="auto" className="block break-words text-base font-medium text-ink">{row.title}</span>
                <span className="text-sm text-ink-muted">{whenLabel(row)}</span>
              </li>
            ))}
          </ul>
          <button type="button" onClick={startOver} className="btn-primary mt-4 flex min-h-14 w-full flex-none items-center justify-center gap-2 text-base font-semibold">
            <Mic className="h-5 w-5" aria-hidden="true" /> Speak again
          </button>
        </div>
      )}

      {paywall && <PaywallSheet trigger={paywall.trigger} moment={paywall.moment} onClose={() => setPaywall(null)} />}
      {consent && (
        <AiConsentDialog
          disclosure={consent}
          error={consentError}
          pending={consentPending}
          onAllow={() => decideConsent('accepted')}
          onDecline={() => decideConsent('declined')}
        />
      )}
    </section>
  )
}
