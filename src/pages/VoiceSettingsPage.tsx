import { lazy, Suspense, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, ChevronLeft, ChevronRight, Mic, ShieldCheck, Sparkles } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { Link, useNavigate } from 'react-router-dom'
import { DICTATION_LANGUAGES, useDictationLanguage } from '../hooks/useDictatedText'
import { deviceCalendarService } from '../lib/deviceCalendar'
import { isNativeIOS } from '../lib/native'
import PaywallSheet from '../components/PaywallSheet'
import { useCredits } from '../hooks/useCredits'
import { purchasesAvailable } from '../lib/purchases'
import { CALENDAR_INBOX_QUERY_KEY, DAY_SUMMARY_QUERY_KEY } from '../services/api'

// Both conditions are build constants, so other builds drop the panel entirely.
const WhisperTestPanel = import.meta.env.DEV && import.meta.env.VITE_TEST_NATIVE_SPEECH === 'true'
  ? lazy(() => import('../components/WhisperTestPanel')) : null

export default function VoiceSettingsPage() {
  const { user, isGuest, isDemoSession, logout } = useAuth()
  const navigate = useNavigate()
  const [language, chooseLanguage] = useDictationLanguage()
  const queryClient = useQueryClient()
  const credits = useCredits()
  const [paywallOpen, setPaywallOpen] = useState(false)
  const premium = credits.summary?.premium ?? null
  const authorization = useQuery({
    queryKey: ['device-calendar-authorization'],
    queryFn: deviceCalendarService.authorization,
    enabled: isNativeIOS,
    retry: false,
  })
  const status = authorization.data?.status
  const checked = Boolean(status) && !authorization.isError
  const connect = useMutation({
    mutationFn: async () => {
      if (status !== 'not_determined') {
        await deviceCalendarService.openSettings()
        return
      }
      const result = await deviceCalendarService.requestFullAccess()
      queryClient.setQueryData(['device-calendar-authorization'], result)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: CALENDAR_INBOX_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: DAY_SUMMARY_QUERY_KEY }),
      ])
    },
  })

  useEffect(() => {
    if (!isNativeIOS) return
    function refresh(event: Event) {
      if ((event as CustomEvent<{ isActive: boolean }>).detail?.isActive) {
        void queryClient.invalidateQueries({ queryKey: ['device-calendar-authorization'] })
      }
    }
    window.addEventListener('healthyflow:app-state', refresh)
    return () => window.removeEventListener('healthyflow:app-state', refresh)
  }, [queryClient])

  return (
    <section className="mx-auto max-w-lg space-y-4 px-5 py-2" aria-labelledby="voice-settings-heading">
      <Link to="/capture" className="-ml-1 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent">
        <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Back
      </Link>
      <h1 id="voice-settings-heading" className="text-3xl font-semibold tracking-tight text-ink">Settings</h1>

      <section aria-label="Current account" className="flex items-center gap-3 rounded-2xl border border-line bg-card p-4">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-ink">{isDemoSession ? 'Demo' : isGuest ? 'Guest' : 'Signed in as'}</h2>
          {!isGuest && !isDemoSession && <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{user?.email}</p>}
        </div>
        {!isGuest && !isDemoSession && user?.email && (
          <button
            type="button"
            className="btn-secondary min-h-11 shrink-0 px-3"
            onClick={() => {
              logout()
              // Login renders in place. Resume dictation after authentication.
              navigate('/capture', { replace: true })
            }}
          >
            Sign out
          </button>
        )}
      </section>

      <section className="space-y-3 rounded-2xl border border-line bg-card p-4" aria-labelledby="voice-calendar-heading">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
            <CalendarDays className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="voice-calendar-heading" className="font-semibold text-ink">{isNativeIOS ? 'iPhone Calendar' : 'Linked calendar'}</h2>
            {isNativeIOS && (
              <p className="text-sm text-ink-muted" role="status">
                {authorization.isError ? 'Could not check calendar access.'
                  : status === 'full_access' ? 'Connected · iPhone default calendar'
                  : status === 'restricted' ? 'Calendar access is restricted on this iPhone.'
                  : status === 'denied' ? 'Calendar access is off.'
                  : status === 'not_determined' ? 'Connect to send scheduled tasks to your calendar.'
                  : 'Checking calendar access…'}
              </p>
            )}
          </div>
        </div>
        {isNativeIOS ? (
          <>
            {authorization.isError && <button type="button" className="btn-secondary min-h-11 px-3" onClick={() => void authorization.refetch()}>Retry</button>}
            {checked && status !== 'restricted' && (
              <button type="button" disabled={connect.isPending} onClick={() => connect.mutate()}
                className={`min-h-11 w-full px-3 ${status === 'not_determined' ? 'btn-primary' : 'btn-secondary'}`}>
                {connect.isPending ? 'Opening…' : status === 'not_determined' ? 'Connect calendar' : 'Open iPhone Settings'}
              </button>
            )}
            {connect.isError && <p role="alert" className="text-sm text-state-danger">Could not change calendar access. Please try again.</p>}
          </>
        ) : (
          <Link to="/settings/connections-advanced" className="btn-secondary inline-flex min-h-11 items-center px-3">Manage calendar connection</Link>
        )}
      </section>

      <label className="block space-y-3 rounded-2xl border border-line bg-card p-4">
        <span className="flex items-center gap-3 font-semibold text-ink">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
            <Mic className="h-5 w-5" aria-hidden="true" />
          </span>
          Dictation language
        </span>
        <select className="input-field min-h-11 w-full" value={language} onChange={(event) => chooseLanguage(event.target.value)}>
          {DICTATION_LANGUAGES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>

      {WhisperTestPanel && isNativeIOS && <Suspense fallback={null}><WhisperTestPanel /></Suspense>}

      {purchasesAvailable && (
        <section className="flex items-center gap-3 rounded-2xl border border-line bg-card p-4" aria-labelledby="premium-heading">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="premium-heading" className="font-semibold text-ink">Premium</h2>
            <p className="text-sm text-ink-muted" role="status">
              {credits.isLoading ? 'Checking…'
                : !credits.summary ? 'Couldn’t check Premium right now.'
                : premium?.active ? `Active${premium.expiresAt ? ` · renews or ends ${new Date(premium.expiresAt).toLocaleDateString()}` : ''}`
                : credits.balance !== null ? `${credits.balance} free left` : 'Free'}
            </p>
          </div>
          {!premium?.active && !credits.isLoading && (
            <button type="button" onClick={() => setPaywallOpen(true)} className="btn-secondary min-h-11 px-3">See Premium</button>
          )}
        </section>
      )}
      {paywallOpen && <PaywallSheet trigger="settings" moment={null} onClose={() => setPaywallOpen(false)} />}

      <div className="space-y-1 border-t border-line pt-2">
        <Link to="/settings/account-billing" state={{ fromVoiceSettings: true }} className="flex min-h-11 items-center justify-between px-1 text-sm font-medium text-ink">
          Account <ChevronRight className="h-4 w-4 text-ink-muted" aria-hidden="true" />
        </Link>
        <Link to="/settings/data-privacy" state={{ fromVoiceSettings: true }} className="flex min-h-11 items-center justify-between px-1 text-sm font-medium text-ink">
          <span className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-ink-muted" aria-hidden="true" /> Privacy and AI permissions</span>
          <ChevronRight className="h-4 w-4 text-ink-muted" aria-hidden="true" />
        </Link>
        <Link to="/today" className="flex min-h-11 items-center justify-between px-1 text-sm font-medium text-ink">
          Full Workspace <ChevronRight className="h-4 w-4 text-ink-muted" aria-hidden="true" />
        </Link>
      </div>
    </section>
  )
}
