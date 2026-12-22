import { ReactNode, useEffect } from 'react'
import toast from 'react-hot-toast'
import { monitorTranscripts } from './lib/local/transcripts'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import Layout from './components/Layout'
import TodayPage from './pages/TodayPage'
import AddItemPage from './pages/AddItemPage'
import WeekViewPage from './pages/WeekViewPage'
import WorkPage from './pages/WorkPage'
import SettingsPage from './pages/SettingsPage'
import SpeakPage from './pages/SpeakPage'
import VoiceSettingsPage from './pages/VoiceSettingsPage'
import AdminPage from './pages/AdminPage'
import CaloriesPage from './pages/CaloriesPage'
import HealthPage from './pages/HealthPage'
import AchievementsPage from './pages/AchievementsPage'
import WorkoutsPage from './pages/WorkoutsPage'
import AssistantPage from './pages/AssistantPage'
import GoalsPage from './pages/GoalsPage'
import ClaimAccountPage from './pages/ClaimAccountPage'
import VerifyEmailPage from './pages/VerifyEmailPage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import LoginPage from './pages/LoginPage'
import SignInPage from './pages/SignInPage'
import DemoPage from './pages/DemoPage'
import PrivacyPolicyPage from './pages/PrivacyPolicyPage'
import TermsOfServicePage from './pages/TermsOfServicePage'
import SupportPage from './pages/SupportPage'
import OAuthConsentPage from './pages/OAuthConsentPage'
import DaySetup from './components/DaySetup'
import FirstRunChoice from './components/DaySetup/FirstRunChoice'
import LoadingSpinner from './components/LoadingSpinner'
import { useSettings } from './hooks/useSettings'
import { useCloudSync } from './hooks/useCloudSync'
import CalendarInboxPage from './pages/CalendarInboxPage'
import CaptureHistoryPage from './pages/CaptureHistoryPage'
import OpenWorkPage from './pages/OpenWorkPage'
import { useDeviceCalendarSync } from './hooks/useDeviceCalendarSync'
import {
  MODULE_PRESENTATIONS,
  resolveHealthAvailability,
  type ModuleAvailability,
  type OptionalModule,
} from './modulePresentation'
import { WEEK_VIEW_ENABLED, WORK_ENABLED } from './featureFlags'
import { talkHandoffState } from './talkHandoff'

export interface ModuleNoticeState {
  moduleNotice: {
    module: OptionalModule | 'health'
    label: string
    message: string
  }
}

function ModuleGate({ availability, module, label, children, retry, disabledRedirect }: {
  availability: ModuleAvailability
  module: OptionalModule | 'health'
  label: string
  children: ReactNode
  retry: () => unknown
  disabledRedirect: string
}) {
  const location = useLocation()
  if (availability === 'enabled') return <>{children}</>
  if (availability === 'disabled') {
    const date = new URLSearchParams(location.search).get('date')
    const redirect = disabledRedirect === '/health' && date
      ? `/health?date=${encodeURIComponent(date)}`
      : disabledRedirect
    return (
      <Navigate
        to={redirect}
        replace
        state={{ moduleNotice: { module, label, message: `${label} is hidden for this account.` } } satisfies ModuleNoticeState}
      />
    )
  }
  if (availability === 'loading') {
    return (
      <div className="flex min-h-[40vh] items-center justify-center" role="status" aria-live="polite">
        <LoadingSpinner size="lg" label={`Checking ${label} availability`} />
      </div>
    )
  }
  return (
    <div className="card mx-auto max-w-lg space-y-4" role="alert">
      <h1 className="text-xl font-semibold text-ink">Could not check {label}</h1>
      <p className="text-ink-muted">Your module settings could not be loaded. This page has not been disabled.</p>
      <button type="button" className="btn-primary px-4 py-2" onClick={() => void retry()}>Retry</button>
    </div>
  )
}

function AssistantRedirect() {
  const location = useLocation()
  return <Navigate to={`/talk${location.search}`} replace />
}

// Conditional render, not a redirect: a first-run user sees the choice screen
// in place at "/", so there is no URL to bounce back from and no loop to
// create. While settings are still loading, `onboardingStatus` reads as
// undefined (not 'active'), so a returning user's Today never flashes the
// choice screen while the fetch is in flight.
function HomeGate() {
  const { settings } = useSettings()
  return settings?.onboardingStatus === 'active' ? <FirstRunChoice /> : <TodayPage />
}

function App() {
  useEffect(() => monitorTranscripts(() => {
    toast.error('Could not check expired transcripts. Will retry.', { id: 'transcript-expiry' })
  }), [])
  const { user, loading } = useAuth()
  const location = useLocation()
  const { modules, retry } = useSettings(Boolean(user) && location.pathname !== '/demo')
  const cloudStatus = useCloudSync()
  const deviceCalendarStatus = useDeviceCalendarSync()
  const healthAvailability = resolveHealthAvailability(modules)
  const modulePages: Record<OptionalModule, ReactNode> = {
    calories: <CaloriesPage />,
    workouts: <WorkoutsPage />,
    achievements: <AchievementsPage />,
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <LoadingSpinner size="lg" />
      </div>
    )
  }

  // Recovery is reached from an email link, by someone who is signed out far more
  // often than not — and a reset link opened while still signed in on another
  // device has to work too. So these sit ahead of the session check rather than
  // inside either branch, which is the only way both cases land on the page
  // instead of the login screen.
  if (location.pathname === '/verify-email' || location.pathname === '/reset-password') {
    return (
      <Routes>
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
      </Routes>
    )
  }

  // The picker, value proof, and acquisition ending sit outside the authenticated
  // application shell. Opening a seeded workspace is an optional secondary path.
  if (location.pathname === '/demo') {
    return (
      <Routes>
        <Route path="/demo" element={<DemoPage />} />
      </Routes>
    )
  }

  if (!user) {
    return (
      <Routes>
        <Route path="/privacy" element={<PrivacyPolicyPage />} />
        <Route path="/terms" element={<TermsOfServicePage />} />
        <Route path="/support" element={<SupportPage />} />
        <Route path="*" element={<LoginPage />} />
      </Routes>
    )
  }

  if (location.pathname === '/oauth/authorize') {
    return <OAuthConsentPage />
  }

  return (
    <>
      <Layout
        cloudStatus={cloudStatus.notification}
        onDismissCloudStatus={cloudStatus.dismiss}
        deviceCalendarStatus={deviceCalendarStatus.notification}
        onDismissDeviceCalendarStatus={deviceCalendarStatus.dismiss}
        onRetryDeviceCalendarSync={deviceCalendarStatus.retry}
      >
        <Routes>
          <Route
            path="/"
            element={new URLSearchParams(location.search).has('demo')
              ? <HomeGate />
              : <Navigate to="/capture" replace />}
          />
          <Route path="/capture" element={<SpeakPage />} />
          <Route path="/inbox" element={<CalendarInboxPage />} />
          <Route path="/history" element={<CaptureHistoryPage />} />
          <Route path="/open" element={<OpenWorkPage />} />
          <Route path="/calendar" element={<TodayPage calendarOnly />} />
          <Route path="/today" element={<HomeGate />} />
          <Route path="/day-setup" element={<DaySetup />} />
          <Route path="/add" element={<AddItemPage />} />
          <Route path="/week" element={WEEK_VIEW_ENABLED ? <WeekViewPage /> : <Navigate to="/" replace />} />
          <Route path="/work" element={WORK_ENABLED ? <WorkPage /> : <Navigate to="/" replace />} />
          <Route path="/talk" element={<AssistantPage />} />
          <Route path="/goals" element={<GoalsPage />} />
          <Route path="/assistant" element={<AssistantRedirect />} />
          <Route path="/claim" element={<ClaimAccountPage />} />
          <Route path="/sign-in" element={<SignInPage />} />
          <Route path="/settings" element={location.hash === '#features'
            ? <Navigate to="/settings/health-tools" replace />
            : <VoiceSettingsPage />} />
          <Route path="/settings/*" element={<SettingsPage />} />
          <Route path="/admin" element={user.role === 'admin' ? <AdminPage /> : <Navigate to="/" replace />} />
          {/* The screen was "Token Manager" until #298; old links still land on it. */}
          <Route path="/token-manager" element={<Navigate to="/admin" replace />} />
          <Route
            path="/meal-ocr-lab"
            element={(
              <Navigate
                to="/talk"
                replace
                state={talkHandoffState({ source: 'nutrition', intent: 'log_nutrition' })}
              />
            )}
          />
          <Route
            path="/health"
            element={(
              <ModuleGate
                availability={healthAvailability}
                module="health"
                label="Health"
                retry={retry}
                disabledRedirect="/"
              >
                <HealthPage />
              </ModuleGate>
            )}
          />
          {MODULE_PRESENTATIONS.map((presentation) => (
            <Route
              key={presentation.id}
              path={presentation.route.path}
              element={(
                <ModuleGate
                  availability={modules[presentation.id]}
                  module={presentation.id}
                  label={presentation.label}
                  retry={retry}
                  disabledRedirect={healthAvailability === 'enabled' ? '/health' : '/'}
                >
                  {modulePages[presentation.id]}
                </ModuleGate>
              )}
            />
          ))}
          <Route path="/privacy" element={<PrivacyPolicyPage />} />
          <Route path="/terms" element={<TermsOfServicePage />} />
          <Route path="/support" element={<SupportPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </>
  )
}

export default App
