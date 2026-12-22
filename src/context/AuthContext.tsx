import { createContext, useContext, useState, useEffect, ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { accountService, authService } from '../services/api'
import { transcripts } from '../lib/local/transcripts'
import { adoptSpeakReview, storeSpeakReview } from '../lib/speak'
import { analytics } from '../lib/analytics'
import { connectPurchases } from '../lib/purchases'
import {
  clearSessionToken,
  endedTheSession,
  forgetSessionUser,
  isGuestSession,
  readRememberedSessionUser,
  readSessionToken,
  rememberSessionUser,
  writeSessionToken,
  type SessionUser,
} from '../lib/session'
import {
  clearDemoAcquisition,
  readDemoAcquisition,
  type DemoPersonaId,
} from '../demoPersonas'
import toast from 'react-hot-toast'
import {
  detachNativePushToken,
  syncNativePushToken,
} from '../lib/push'
import { clearTodayWidget, clearWidgetForNewOwner } from '../lib/widget'
import { isNativeIOS } from '../lib/native'
import {
  clearLocalDay,
  loadLocalDatabase,
  opensWithoutSession,
  readLocalDayIdentity,
  replaceLocalDay,
  resetLocalStore,
} from '../lib/local/store'
import { adoptAccountDay, countLocalDay, localDayFromExport, type AdoptionChoice } from '../lib/local/adopt'
import {
  AccountDayRestorationError,
  forgetLocalDayOwner,
  holdsLocalDay,
  rememberLocalDayOwner,
  restoreAccountDayForSession,
  setLocalDayUser,
} from '../lib/local/services'

// The identity a session carries. `email` is null for a Guest, and only for a
// Guest — the whole test for one is the absence of an email.
type User = SessionUser

type AuthProvider = 'google' | 'apple'

/** What signing in would do, worked out before anything is written. */
export type SignInPreview = {
  session: { user: User; token: string }
  accountDay: Awaited<ReturnType<typeof localDayFromExport>>
  onDevice: ReturnType<typeof countLocalDay> | null
  fromAccount: ReturnType<typeof countLocalDay>
  deviceDay: Awaited<ReturnType<typeof loadLocalDatabase>> | null
}

/** The analytics enum is narrower than the session's; anything else is a password. */
const method_ = (authMethod: string): 'password' | 'google' | 'apple' =>
  authMethod === 'google' || authMethod === 'apple' ? authMethod : 'password'

interface AuthContextType {
  user: User | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  loginWithProvider: (
    provider: AuthProvider,
    accessToken: string,
    invite?: string,
    displayName?: string,
  ) => Promise<void>
  startGuestSession: () => Promise<void>
  previewSignIn: (
    method: 'password' | AuthProvider,
    credentials: { email?: string; password?: string; accessToken?: string },
  ) => Promise<SignInPreview>
  completeSignIn: (preview: SignInPreview, choice: AdoptionChoice) => Promise<void>
  claimAccount: (
    method: 'password' | AuthProvider,
    credentials: { email?: string; password?: string; name?: string; accessToken?: string },
  ) => Promise<void>
  startDemoSession: (persona: DemoPersonaId) => Promise<void>
  leaveDemoSession: () => Promise<boolean>
  signup: (email: string, password: string, name: string, invite?: string) => Promise<void>
  logout: () => void
  /**
   * Re-read the identity from the server.
   *
   * For the one case where something the session reports has just changed
   * server-side and nothing local knows it: confirming an email address (#235).
   * Resolves false when the session could not be re-read, so a caller can leave
   * what it has on screen rather than showing a worse answer.
   */
  refreshSession: () => Promise<boolean>
  completeAccountDeletion: () => void
  isDemoSession: boolean
  isGuest: boolean
  hasDemoReturnSession: boolean
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

const LEGACY_DEMO_EMAIL = 'demo@healthyflow.com'
const DEMO_RETURN_TOKEN_KEY = 'healthyflow-demo-return-token-v1'

// A Guest has no email, so they are never a demo persona: a persona is seeded,
// shared and disposable, and a Guest's day is their own.
function isDemoEmail(email: string | null) {
  return email !== null && (email === LEGACY_DEMO_EMAIL || email.startsWith('demo-'))
}

function clearDemoState() {
  localStorage.removeItem('demoPersona')
}

function identifyUser(userData: User) {
  analytics.identify(userData.id, {
    email: userData.email,
    name: userData.name,
    role: userData.role,
    is_demo: isDemoEmail(userData.email),
    is_guest: isGuestSession(userData),
  })
  if (!isDemoEmail(userData.email)) {
    void connectPurchases(userData.id).catch((error) => {
      console.error('[purchases] could not connect the signed-in user:', error)
    })
    void syncNativePushToken().catch((error) => {
      console.error('[push] could not attach native device to signed-in user:', error)
    })
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setCurrentUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [hasDemoReturnSession, setHasDemoReturnSession] = useState(
    () => Boolean(sessionStorage.getItem(DEMO_RETURN_TOKEN_KEY)),
  )
  const queryClient = useQueryClient()

  /**
   * Take on an identity, and point the day at wherever that identity's day lives.
   *
   * A Guest's day is on the device, so the services have to know before any query
   * runs — which is why this sits beside `setUser` rather than in an effect that
   * could land after the first fetch.
   */
  /**
   * Open the day this device is holding, whoever the server thinks we are.
   *
   * A day on the device must never send anyone to the login screen: the only
   * thing a Guest can do there is start again, and starting again mints a new
   * identity that cannot read the day sitting under it. That is how a real day
   * was lost.
   *
   * The document names its own owner, so no token and no network are needed to
   * know who to open it as. A Guest is by definition an account with no email,
   * which is the whole identity Today needs. The remembered identity is preferred
   * when it matches, because it carries the real name.
   *
   * **Only a Guest's day.** This used to open whatever the document held, and an
   * account that logged out was reopened as a Guest on the next launch — its whole
   * day readable and writable with no token and no password, and no Logout button
   * left to try again. An account holder has credentials, so the login screen is a
   * front door for them rather than the dead end it is for a Guest.
   */
  const adoptLocalDayOwner = async (): Promise<boolean> => {
    const owner = await readLocalDayIdentity().catch(() => null)
    if (!owner || !opensWithoutSession(owner)) return false

    const remembered = readRememberedSessionUser()
    establishSession(remembered?.id === owner.id ? remembered : {
      id: owner.id,
      email: null,
      name: 'Guest',
      role: 'user',
      authMethod: 'guest',
      // No address, so nothing to have proven. False here is the truth, not a
      // placeholder for an answer we could not get.
      emailVerified: false,
    })
    return true
  }

  /**
   * Take on an identity, and record it.
   *
   * Every path that establishes a session goes through here, because the one path
   * that did not is exactly what broke. `applyVerifiedSession` recorded the
   * identity on verify and nothing else did — so signing in from a guest session
   * left the *previous* identity cached. Reopen the app with the server
   * unreachable after that, and it came back as whoever you used to be, holding a
   * day that belonged to whoever you now are, and refusing to let you sign in
   * because the two did not match.
   */
  const establishSession = (userData: User) => {
    identifyUser(userData)
    adoptUser(userData)
  }

  const refreshSession = async (): Promise<boolean> => {
    if (!readSessionToken()) return false
    try {
      const { user: userData } = await authService.verifyToken()
      establishSession(userData)
      return true
    } catch {
      // Not a sign-out: this is a convenience re-read, and a failed one leaves
      // the session exactly as it was. Ending it here would log someone out for
      // a blip on a screen that was only trying to update a badge.
      return false
    }
  }

  const adoptUser = (userData: User | null) => {
    // Recorded here rather than at each call site, because a call site is exactly
    // what got missed: only `applyVerifiedSession` remembered the identity, so
    // signing in from a guest session left the previous one cached, and reopening
    // offline came back as whoever you used to be. Every path funnels through
    // `adoptUser`, so putting it here makes forgetting impossible.
    void clearWidgetForNewOwner(readRememberedSessionUser()?.id ?? null, userData?.id ?? null).catch((error) => {
      console.error('[widget] could not clear Today widget for a new owner:', error)
    })
    if (userData) rememberSessionUser(userData)
    else forgetSessionUser()
    setLocalDayUser(holdsLocalDay(userData) ? userData!.id : null, userData?.email ?? null)
    setCurrentUser(userData)
  }

  useEffect(() => {
    const token = readSessionToken()
    const returnToken = sessionStorage.getItem(DEMO_RETURN_TOKEN_KEY)
    const tokenToVerify = token ?? returnToken
    if (tokenToVerify) {
      // Verify token and get user info
      authService.verifyToken(token ? undefined : tokenToVerify)
        .then(async ({ user: userData, renewedToken }) => {
          if (!token && returnToken) {
            // A re-issued session supersedes the one we verified with, so store
            // the fresher of the two.
            writeSessionToken(renewedToken ?? returnToken)
            sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
            setHasDemoReturnSession(false)
          }
          if (!isDemoEmail(userData.email)) {
            clearDemoState()
            sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
            setHasDemoReturnSession(false)
          }
          if (isNativeIOS && userData.email !== null && !isDemoEmail(userData.email)) {
            await restoreAccountDayForSession({
              user: userData,
              token: renewedToken ?? tokenToVerify,
              downloadArchive: accountService.exportArchive,
            })
          }
          establishSession(userData)
        })
        .catch(async (error) => {
          if (error instanceof AccountDayRestorationError) {
            toast.error('Your account is valid, but its day could not be opened on this iPhone. Nothing was changed.')
            queryClient.clear()
            return
          }
          // Only an answer ends a session. A server that could not be reached
          // changes nothing — the day is on this device and does not need it
          // (TARGET.md), and for a Guest the session is the only key to their row
          // (ADR-0010), so discarding it over a network blip strands the day.
          if (endedTheSession(error)) {
            // The server answered and refused. That token is dead, so stop
            // sending it — but the day here is untouched by that.
            clearSessionToken()
            forgetSessionUser()
          }

          // The document names its own owner, and it is the thing we are about to
          // read, so it decides who we open as — ahead of any cached identity,
          // which can be one session out of date.
          if (await adoptLocalDayOwner().catch(() => false)) {
            toast('Your day is on this iPhone. Sign in or create an account to use AI.')
            return
          }

          const remembered = readRememberedSessionUser()
          if (!endedTheSession(error) && token && remembered) {
            if (isNativeIOS && remembered.email !== null && !isDemoEmail(remembered.email)) {
              try {
                await restoreAccountDayForSession({
                  user: remembered,
                  token,
                  // Offline restoration may re-select a matching document, but
                  // it must not invent an archive when this device has none.
                  downloadArchive: async () => { throw error },
                })
              } catch {
                toast.error('Your account could not be verified and its Local day is unavailable.')
                queryClient.clear()
                return
              }
            }
            establishSession(remembered)
            return
          }

          clearSessionToken()
          forgetSessionUser()
          // The session is gone, but the day is not. Opening it beats a login
          // screen whose only action would destroy it.
          void clearTodayWidget().catch((error) => {
            console.error('[widget] could not clear signed-out Today widget:', error)
          })
          if (!token && returnToken) {
            sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
            setHasDemoReturnSession(false)
          }
          queryClient.clear()
        })
        .finally(() => {
          setLoading(false)
        })
    } else {
      // No token at all — but a day on this device is still someone's day, and it
      // says whose. Opening it is the difference between a returning Guest and a
      // stranger.
      void adoptLocalDayOwner()
        .catch(() => false)
        .then((opened) => {
          if (!opened) {
            void clearTodayWidget().catch((error) => {
              console.error('[widget] could not clear signed-out Today widget:', error)
            })
          }
        })
        .finally(() => setLoading(false))
    }
  }, [queryClient])

  /**
   * Bring an account's day onto this device before opening its session.
   *
   * A returning account may already have newer Local changes left here after a
   * logout, so this is the same identity-aware join used by Cloud sync rather
   * than a blind replacement. A first login reads an empty document and simply
   * takes the archive. Nothing that establishes the session happens until the
   * resulting document has been validated and written successfully.
   */
  const placeAccountDayOnDevice = async (session: { user: User; token: string }) => {
    const archive = await accountService.exportArchive(session.token)
    const accountDay = localDayFromExport(session.user.id, archive)
    const deviceDay = await loadLocalDatabase(session.user.id)
    const adopted = adoptAccountDay(deviceDay, accountDay, 'keep_both')
    await replaceLocalDay(adopted)
    rememberLocalDayOwner(session.user.id)
  }

  const login = async (email: string, password: string) => {
    let session: Awaited<ReturnType<typeof authService.login>>
    try {
      session = await authService.login(email, password)
    } catch (error) {
      toast.error('Invalid credentials')
      throw error
    }

    try {
      await placeAccountDayOnDevice(session)
    } catch (error) {
      toast.error('Could not bring your day onto this device. Nothing was changed.')
      throw error
    }

    const { user: userData, token } = session
    queryClient.clear()
    if (!isDemoEmail(userData.email)) clearDemoState()
    sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
    setHasDemoReturnSession(false)
    clearDemoAcquisition()
    writeSessionToken(token)
    identifyUser(userData)
    analytics.capture('logged_in', { is_demo: isDemoEmail(userData.email) })
    adoptUser(userData)
    toast.success('Welcome back! Your day is on this device.')
  }

  const loginWithProvider = async (
    provider: AuthProvider,
    accessToken: string,
    invite?: string,
    displayName?: string,
  ) => {
    const acquisition = readDemoAcquisition()
    const result = await authService.providerSession(provider, accessToken, invite, displayName)
    const { user: userData, token, isNewUser } = result
    try {
      await placeAccountDayOnDevice(result)
    } catch (error) {
      toast.error(isNewUser
        ? 'Your account was created, but its day could not be saved on this device. Sign in to retry.'
        : 'Could not bring your day onto this device. Nothing was changed.')
      throw error
    }
    queryClient.clear()
    clearDemoState()
    sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
    setHasDemoReturnSession(false)
    writeSessionToken(token)
    identifyUser(userData)
    if (isNewUser) {
      analytics.identify(userData.id, {
        email: userData.email,
        name: userData.name,
        role: userData.role,
        is_demo: false,
        onboarding_status: 'active',
      }, { signed_up_at: new Date().toISOString() })
      analytics.capture('signed_up', {
        method: provider,
        source: acquisition ? 'demo' : 'direct',
        persona: acquisition?.persona,
      })
      toast.success('Account created. Welcome to HealthyFlow.')
    } else {
      clearDemoAcquisition()
      analytics.capture('logged_in', { method: provider, is_demo: false })
      toast.success('Welcome back!')
    }
    adoptUser(userData)
  }

  const signup = async (email: string, password: string, name: string, invite?: string) => {
    let result: Awaited<ReturnType<typeof authService.signup>>
    try {
      result = await authService.signup(email, password, name, invite)
    } catch (error: any) {
      const msg = error?.response?.data?.error || 'Signup failed'
      toast.error(msg)
      throw error
    }

    try {
      await placeAccountDayOnDevice(result)
    } catch (error) {
      toast.error('Your account was created, but its day could not be saved on this device. Sign in to retry.')
      throw error
    }

    const acquisition = readDemoAcquisition()
    const { user: userData, token } = result
    queryClient.clear()
    clearDemoState()
    sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
    setHasDemoReturnSession(false)
    writeSessionToken(token)
    analytics.identify(userData.id, {
      email: userData.email,
      name: userData.name,
      role: userData.role,
      is_demo: isDemoEmail(userData.email),
      onboarding_status: 'active',
    }, { signed_up_at: new Date().toISOString() })
    analytics.capture('signed_up', {
      method: 'password',
      source: acquisition ? 'demo' : 'direct',
      persona: acquisition?.persona,
    })
    adoptUser(userData)
    toast.success('Account created. Welcome to HealthyFlow.')
  }

  /**
   * Start without an account.
   *
   * The row created here holds identity and a credit balance; the day itself is
   * written to this device and nowhere else. There is no email and no password, so
   * this session is the only key back to it (ADR-0010) — which is what the entry
   * point has to say before anyone taps it.
   */
  const startGuestSession = async () => {
    const { user: userData, token } = await authService.startGuestSession()
    queryClient.clear()
    clearDemoState()
    sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
    setHasDemoReturnSession(false)
    resetLocalStore()
    writeSessionToken(token)
    rememberLocalDayOwner(userData.id)
    identifyUser(userData)
    analytics.capture('guest_started')
    adoptUser(userData)
  }

  /**
   * Become an account holder on the row you already hold.
   *
   * The `userId` does not change, so the Local day needs no migration, no upload
   * and no refetch — `adoptUser` resolves to the same id it already had, and
   * Today does not even flicker. Every failure throws with the session and the
   * day untouched.
   */
  const claimAccount = async (
    method: 'password' | AuthProvider,
    credentials: { email?: string; password?: string; name?: string; accessToken?: string },
  ) => {
    const { user: userData, token } = method === 'password'
      ? await authService.claim(credentials.email!, credentials.password!, credentials.name!)
      : await authService.claimWithProvider(method, credentials.accessToken!, credentials.name)

    writeSessionToken(token)
    identifyUser(userData)
    analytics.capture('signed_up', { method, source: 'guest' })
    adoptUser(userData)
    toast.success('Account created. Your day stayed right where it was.')
  }

  /**
   * Sign in to an account that already exists, from a Guest session.
   *
   * Two identities meet here, and so do two days. This runs in two halves on
   * purpose: `previewSignIn` authenticates and reads the account's day *without
   * writing anything*, so the person can be shown real numbers before choosing;
   * `completeSignIn` is the only step that touches their device.
   *
   * Splitting it is what makes the choice honest. A single call would have to
   * decide before asking.
   */
  const previewSignIn = async (
    method: 'password' | AuthProvider,
    credentials: { email?: string; password?: string; accessToken?: string },
  ) => {
    const session = method === 'password'
      ? await authService.login(credentials.email!, credentials.password!)
      : await authService.providerSession(method, credentials.accessToken!)

    // Read with the new token explicitly rather than storing it first: nothing is
    // committed until the person has chosen.
    const archive = await accountService.exportArchive(session.token)
    const accountDay = localDayFromExport(session.user.id, archive)
    const deviceDay = user ? await loadLocalDatabase(user.id) : null

    return {
      session,
      accountDay,
      onDevice: deviceDay ? countLocalDay(deviceDay) : null,
      fromAccount: countLocalDay(accountDay),
      deviceDay,
    }
  }

  const completeSignIn = async (
    preview: Awaited<ReturnType<typeof previewSignIn>>,
    choice: AdoptionChoice,
  ) => {
    const { session, accountDay, deviceDay } = preview
    const adopted = deviceDay ? adoptAccountDay(deviceDay, accountDay, choice) : accountDay

    // The day lands first. If this throws, the session is untouched and the Guest
    // is still themselves, with their day where it was. The guest's own document
    // is retired in the same call, once the account's is safely stored.
    await replaceLocalDay(adopted, user?.id ?? null)
    if (user) {
      const keep = choice === 'keep_both'
      try {
        adoptSpeakReview(localStorage, user.id, session.user.id, keep)
      } catch {
        toast.error(keep ? 'Your unfinished draft could not be moved.' : 'Could not erase the local draft.')
      }
      await transcripts.handOver(user.id, session.user.id, keep).catch(() =>
        toast.error(keep ? 'Saved transcripts could not be moved.' : 'Could not erase local transcripts.'))
    }

    queryClient.clear()
    clearDemoState()
    sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
    setHasDemoReturnSession(false)
    writeSessionToken(session.token)
    rememberLocalDayOwner(session.user.id)
    identifyUser(session.user)
    analytics.capture('logged_in', { is_demo: false, method: method_(session.user.authMethod) })
    adoptUser(session.user)
    toast.success('Signed in. Your day is on this iPhone.')
  }

  const startDemoSession = async (persona: DemoPersonaId) => {
    try {
      const acquisition = readDemoAcquisition()
      const returnToken = user && !isDemoEmail(user.email)
        ? readSessionToken()
        : null
      const { user: userData, token } = await authService.startDemoSession(persona)
      queryClient.clear()
      if (returnToken && !sessionStorage.getItem(DEMO_RETURN_TOKEN_KEY)) {
        sessionStorage.setItem(DEMO_RETURN_TOKEN_KEY, returnToken)
        setHasDemoReturnSession(true)
      }
      writeSessionToken(token)
      localStorage.setItem('demoPersona', persona)
      identifyUser(userData)
      analytics.capture('demo_started', {
        persona,
        entry_source: acquisition?.entrySource,
      })
      adoptUser(userData)
      toast.success('Demo loaded')
    } catch (error: any) {
      const msg = error?.response?.data?.error || 'Could not start demo'
      toast.error(msg)
      throw error
    }
  }

  const leaveDemoSession = async () => {
    const returnToken = sessionStorage.getItem(DEMO_RETURN_TOKEN_KEY)

    if (!returnToken) {
      clearSessionToken()
      clearDemoState()
      queryClient.clear()
      analytics.reset()
      adoptUser(null)
      return false
    }

    sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
    setHasDemoReturnSession(false)
    try {
      const { user: userData, renewedToken } = await authService.verifyToken(returnToken)
      writeSessionToken(renewedToken ?? returnToken)
      clearDemoState()
      identifyUser(userData)
      adoptUser(userData)
      queryClient.clear()
      return true
    } catch {
      clearSessionToken()
      clearDemoState()
      queryClient.clear()
      analytics.reset()
      adoptUser(null)
      return false
    }
  }

  const logout = () => {
    const authToken = readSessionToken()
    void detachNativePushToken(authToken).catch((error) => {
      console.error('[push] could not detach native device during logout:', error)
    })
    void clearTodayWidget().catch((error) => {
      console.error('[widget] could not clear Today widget during logout:', error)
    })
    clearSessionToken()
    forgetSessionUser()
    clearDemoState()
    sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
    setHasDemoReturnSession(false)
    clearDemoAcquisition()
    resetLocalStore()
    queryClient.clear()
    analytics.reset()
    adoptUser(null)
    toast.success('Logged out successfully')
  }

  const completeAccountDeletion = () => {
    void clearTodayWidget().catch((error) => {
      console.error('[widget] could not clear Today widget after account deletion:', error)
    })
    // Deleting the account has to take the day with it. For a Guest this file is
    // the only copy there has ever been, so leaving it behind would both lie about
    // the deletion and block the next session on this device.
    if (user) {
      try {
        storeSpeakReview(localStorage, user.id, null)
      } catch {
        toast.error('Could not erase the local draft.')
      }
      void transcripts.erase(user.id).catch(() => toast.error('Could not erase local transcripts.'))
    }
    void clearLocalDay(user?.id).catch((error) => {
      console.error('[local] could not erase the day on this device:', error)
    })
    forgetLocalDayOwner()
    clearSessionToken()
    forgetSessionUser()
    clearDemoState()
    sessionStorage.removeItem(DEMO_RETURN_TOKEN_KEY)
    setHasDemoReturnSession(false)
    clearDemoAcquisition()
    localStorage.removeItem('healthyflow-assistant-conversations-v1')
    localStorage.removeItem('healthyflow-assistant-conversations-v1-migrated')
    queryClient.clear()
    analytics.reset()
    adoptUser(null)
    toast.success('Account deleted')
  }

  return (
    <AuthContext.Provider value={{
      user,
      loading,
      login,
      loginWithProvider,
      startGuestSession,
      claimAccount,
      previewSignIn,
      completeSignIn,
      startDemoSession,
      leaveDemoSession,
      signup,
      logout,
      refreshSession,
      completeAccountDeletion,
      isDemoSession: Boolean(user && isDemoEmail(user.email)),
      isGuest: isGuestSession(user),
      hasDemoReturnSession,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
