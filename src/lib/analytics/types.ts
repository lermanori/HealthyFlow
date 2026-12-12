// Product telemetry contracts. This is the single place event names and their
// property shapes are defined — see docs/analytics/STRATEGY.md for why each
// event exists and docs/analytics/README.md for how to add one.
//
// Not to be confused with `analyticsService` in src/services/api.ts, which is
// the user-facing productivity-charts feature.

export type ItemType = 'task' | 'habit' | 'grocery' | 'meal' | 'workout'
export type ItemSource = 'manual' | 'ai_parse'

/** Event name → property payload. `void` means the event carries no properties. */
export type AnalyticsEvents = {
  // Lifecycle & identity
  signup_cta_clicked: {
    destination: 'app' | 'signup' | 'waitlist'
    placement:
      | 'navigation'
      | 'hero'
      | 'everything_grid'
      | 'guest'
      | 'claimed_account'
      | 'free_plan'
      | 'founding_plan'
      | 'final'
    access_mode: 'open' | 'waitlist'
  }
  waitlist_submitted: {
    source: 'landing' | 'login' | 'demo'
    persona?: 'maya' | 'noam' | 'lina' | 'amir'
  }
  signed_up: {
    method: 'password' | 'google' | 'apple'
    // Optional since ADR-0012: credits and account creation are separate
    // products, and Claim grants nothing.
    credit_cohort?: 'founding' | 'standard'
    onboarding_credits?: number
    // `guest` is the funnel this whole piece of work exists to open: someone who
    // used the app first and created an account afterwards.
    source?: 'direct' | 'demo' | 'guest'
    persona?: 'maya' | 'noam' | 'lina' | 'amir'
  }
  logged_in: { is_demo: boolean; method?: 'password' | 'google' | 'apple' }
  demo_picker_viewed: { entry_source: string }
  demo_value_proof_viewed: {
    persona: 'maya' | 'noam' | 'lina' | 'amir'
    entry_source: string
  }
  demo_value_proof_completed: {
    persona: 'maya' | 'noam' | 'lina' | 'amir'
    destination: 'outcome' | 'workspace'
  }
  demo_started: {
    persona: 'maya' | 'noam' | 'lina' | 'amir'
    entry_source?: string
  }
  /**
   * Someone opened the app without an account. The counterpart to `signed_up`:
   * together they are the only measure of whether removing the account wall is
   * what actually gets a day into the product.
   */
  guest_started: void
  demo_progressed: {
    persona: 'maya' | 'noam' | 'lina' | 'amir'
    step_id: string
    progress_percent: number
  }
  demo_ended: {
    persona: 'maya' | 'noam' | 'lina' | 'amir'
    reason: 'finished' | 'closed'
  }
  demo_acquisition_clicked: {
    persona: 'maya' | 'noam' | 'lina' | 'amir'
    destination: 'signup' | 'waitlist' | 'return'
    access_mode: 'open' | 'waitlist' | 'restored_session' | 'existing_session'
  }
  first_real_day_activation_completed: {
    persona: 'maya' | 'noam' | 'lina' | 'amir'
  }
  onboarding_completed: void
  onboarding_skipped: void
  first_run_path_selected: {
    path: 'talk' | 'today'
  }
  /**
   * Every day setup completion, including re-runs. `changed_window` is the first
   * event in the product that says whether anyone declares their real usable day
   * — the largest available lever on `planning_window_missing`.
   */
  day_setup_completed: {
    run: 'first' | 'repeat'
    steps_answered: number
    wrote_goals: boolean
    wrote_habits: boolean
    changed_window: boolean
  }
  day_setup_abandoned: { step_id: string }

  // Core loop (captured at the taskService layer, covering all UI paths)
  item_created: {
    item_type: ItemType
    category: string
    source: ItemSource
    has_start_time: boolean
    repeat: 'none' | 'daily' | 'weekly'
  }
  item_completed: { item_type: ItemType; category: string }

  // AI value moment
  ai_parse_requested: {
    surface: 'tasks' | 'meals'
    input: 'text' | 'photo' | 'text+photo'
    succeeded: boolean
    item_count: number | null
  }
  ai_question_asked: {
    surface: 'talk'
    entry_point: 'talk' | 'first_run' | 'today' | 'add' | 'nutrition' | 'workouts' | 'work' | 'daily_signal' | 'kickoff'
    has_attachment: boolean
    model: string
  }

  // Modules
  calorie_entry_logged: { source: ItemSource }
  weight_logged: void
  workout_logged: void
  achievement_recorded: void
  google_calendar_connected: void
  pwa_installed: void
  day_progress_shared: { addressed: number; total: number }
  native_version_blocked: {
    current_version: string
    minimum_version: string
    policy_source: 'live' | 'cache'
  }
  native_update_available: {
    current_version: string
    latest_version: string
    policy_source: 'live' | 'cache'
  }
  native_update_dismissed: {
    current_version: string
    latest_version: string
  }
  // `trigger` separates the blocking gate from the dismissible soft nudge.
  native_update_opened: {
    current_version: string
    target_version: string
    trigger: 'blocked' | 'nudge'
  }

  // Speak funnel: said → reviewed → added → confirmed in the calendar.
  // Counts only, never the words (ADR-0028 metrics).
  capture_submitted: { source: 'dictation' | 'typed' }
  capture_reviewed: { item_count: number }
  capture_empty: void
  capture_failed: { code: string }
  capture_added: { item_count: number }
  capture_in_calendar: { item_count: number; confirmed: boolean }

  // Paywall and purchase. `trigger` separates the 80% nudge from the hard stop.
  paywall_viewed: { trigger: PaywallTrigger; used: number | null; size: number | null }
  paywall_dismissed: { trigger: PaywallTrigger }
  purchase_started: { trigger: PaywallTrigger; product_id: string }
  purchase_completed: { trigger: PaywallTrigger; product_id: string; premium_active: boolean }
  purchase_cancelled: { trigger: PaywallTrigger; product_id: string }
  purchase_failed: { trigger: PaywallTrigger; product_id: string | null; stage: 'offerings' | 'purchase' | 'refresh' }
  purchase_restored: { premium_active: boolean }

  // Free-v1 AI actions and founder contact
  credits_exhausted: void
  founders_club_opened: { kind: 'feedback' | 'more_actions' }
  founders_club_request_sent: { kind: 'feedback' | 'more_actions' }
}

export type PaywallTrigger = 'usage_80' | 'exhausted' | 'settings'

export type AnalyticsEventName = keyof AnalyticsEvents

/** Person properties. `setOnce` variants never overwrite an existing value. */
export type UserProperties = {
  /** Null for a Guest, who has no email. Absent means "unchanged", null means "none". */
  email?: string | null
  name?: string
  role?: 'admin' | 'user'
  is_demo?: boolean
  is_guest?: boolean
  onboarding_status?: 'active' | 'completed' | 'skipped'
  first_run_path?: 'talk' | 'today'
  subscription_active?: boolean
  premium_active?: boolean
  credit_balance_bucket?: 'none' | 'low' | 'ok'
  signup_credit_cohort?: 'founding' | 'standard'
  onboarding_credit_grant?: number
}

export type UserPropertiesOnce = {
  signed_up_at?: string
  /** Set once, ever. Survives the identity merge when a Guest Claims. */
  day_setup_first_completed_at?: string
}

/**
 * What a concrete analytics backend must implement. Implementations must never
 * throw out of these methods — the app treats analytics as fire-and-forget.
 */
export interface AnalyticsProvider {
  init(): void
  identify(userId: string, props?: Record<string, unknown>): void
  setUserProperties(props: Record<string, unknown>, setOnce?: Record<string, unknown>): void
  capture(event: string, props?: Record<string, unknown>): void
  page(path: string, properties?: Record<string, unknown>): void
  reset(): void
  isFeatureEnabled(flag: string): boolean
  /** Subscribe to flag availability; returns an unsubscribe function. */
  onFlagsLoaded(callback: () => void): () => void
}
