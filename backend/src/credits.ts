import { createHmac } from 'node:crypto'
import { db } from './supabase-client'
import type { TokenUsage } from './openai'
import { z } from 'zod'
import {
  AdminSpendSchema,
  LedgerPageSchema,
  type AdminSpend,
  type LedgerFilter,
  type LedgerPage,
} from './admin-overview-contracts'
import {
  ActionPriceSchema,
  CreditSummarySchema,
  FREE_PACKAGE_SIZE,
  type FreeCreditGrant,
} from './credit-contracts'
import { AiConsent } from './ai-consent'
import { Premium } from './premium'

// ─────────────────────────────────────────────────────────────────────────────
// COST LEDGER — internal accounting only. Never prices anything a user sees.
//
// One app token is one milli-dollar of OpenAI spend. These constants meter what
// a call cost us so `cost_usd` can be recorded and reported; since ADR-0016 they
// have no bearing on what the user is charged. Do not reintroduce them into a
// price: a user-facing price is an ACTION_PRICE below, and the two must never
// share a unit again.
// ─────────────────────────────────────────────────────────────────────────────
export const APP_TOKENS_PER_USD = 1000
export const MARKUP_RATE = 0.25
export const MIN_MARKUP_TOKENS = 5
export const MIN_RESERVE_TOKENS = 5

// ─────────────────────────────────────────────────────────────────────────────
// SALE UNITS — what a user holds and spends. A credit is one action (ADR-0016).
//
// The weights are deliberately not cost-proportional: a photo costs ~13x a text
// call to serve and a premium model ~63x, compressed here to 5x and 10x so the
// expensive surfaces stay affordable. Every class still carries margin — 98%,
// 95% and 88% of the pack price respectively.
// ─────────────────────────────────────────────────────────────────────────────
export type ActionClass = 'text' | 'photo' | 'premium'

export const ACTION_PRICE: Record<ActionClass, number> = {
  text: 1,
  photo: 5,
  premium: 10,
}

/** Models a user may opt into that bill as `premium`. Everything else is standard. */
export const PREMIUM_MODELS: readonly string[] = ['gpt-5.4', 'gpt-5.5']

export const PROMO_PRICE_USD = 9
export const REGULAR_PRICE_USD = 19
export const TOP_UP_PRICE_USD = 5
export const TOP_UP_CREDITS = 300
export const FOUNDING_MEMBER_LIMIT = 100

/** Refilled to a free account on its first action of a calendar month. */
export const MONTHLY_FREE_CREDITS = FREE_PACKAGE_SIZE.monthly

/**
 * When proving your address became a condition of the monthly grant (ADR-0026).
 *
 * Accounts created before this kept an allowance they were given under the old
 * rule; interrupting them for a condition that did not exist when they signed
 * up would punish the wrong people. Farming is prospective, so nothing is lost
 * by letting them be.
 */
export const VERIFICATION_REQUIRED_FROM = new Date('2026-09-15T00:00:00.000Z')

/** Granted to a Guest once, on their first AI action (ADR-0018). */
export const GUEST_INITIAL_CREDITS = FREE_PACKAGE_SIZE.guest_initial

// ─────────────────────────────────────────────────────────────────────────────
// SUBSCRIPTION ENTITLEMENTS — what Cloud includes before the balance is touched.
//
// Text is not metered: at $0.0003 a call, metering costs more in lost conversions
// than it saves. The caps sit only where cost is real. Past a cap a subscriber
// falls through to their credit balance; they are never refused for being over.
// ─────────────────────────────────────────────────────────────────────────────
export const SUB_TEXT_DAILY_CAP = 100
export const SUB_PHOTO_MONTHLY_CAP = 100
export const SUB_PREMIUM_MONTHLY_CAP = 50

// ─────────────────────────────────────────────────────────────────────────────
// COST GUARDS — the blast radius of a bug, a loop, or an abusive account.
//
// These bound spending on the one service billed by usage. They are deliberately
// generous against real use and tight against runaway: FREE_DAILY_ACTION_CAP is
// ~60x a heavy day, and the global ceiling is ~100x a thousand-subscriber day.
// See docs/runbooks/cost-guards.md for the vendor-side limits that back these.
// ─────────────────────────────────────────────────────────────────────────────
/** Actions a single account may take in one day, whatever its balance. */
export const FREE_DAILY_ACTION_CAP = 200
/** Total OpenAI spend, all users, in one UTC day, before AI refuses to run. */
export const GLOBAL_DAILY_COST_CEILING_USD = Number(
  process.env.GLOBAL_DAILY_COST_CEILING_USD ?? 25
)
/** Longest prompt we will send. One paste cannot buy an unbounded call. */
export const MAX_PROMPT_CHARS = 24_000
/** Images accepted in a single request. */
export const MAX_IMAGES_PER_REQUEST = 4
/**
 * How long one network holds the Guest action grant (ADR-0023).
 *
 * ADR-0018's "once" was keyed only to the Guest row, so delete-and-reinstall
 * minted a fresh grant. The reservation is taken at Guest creation and keyed to
 * the client network, which is a coarse instrument on purpose: a shared NAT
 * yields one Guest grant per day, and everyone else on it is told so and offered
 * Claim. Raise this only with the false-positive cost in mind.
 */
export const GUEST_GRANT_IP_WINDOW_HOURS = Number(
  process.env.GUEST_GRANT_IP_WINDOW_HOURS ?? 24
)

/**
 * The reservation key for one client network.
 *
 * HMAC rather than a bare digest: the entire IPv4 space is 2^32, so a plain
 * SHA-256 table inverts it in seconds and `guest_grant_ips` would become a log
 * of who used HealthyFlow from where. Both failure modes throw rather than
 * returning a shared constant — a blank key would hand every Guest without a
 * resolvable address the same reservation and lock all of them out at once.
 */
export function hashClientIp(ip: string | undefined, secret: string): string {
  if (!secret) throw new Error('A server secret is required to key a Guest grant network')
  if (!ip) throw new Error('A client address is required to key a Guest grant network')
  return createHmac('sha256', secret).update(ip).digest('hex')
}
// ponytail: flat heuristic, biased HIGH on purpose. gpt-4o-mini bills images at
// a large multiplier (a high-detail image can run ~25k tokens), so we over-reserve
// here; settle refunds the unused estimate. Better to over-hold than to underfund
// the call. Replace with a size/detail-aware estimate if image volume grows.
export const ESTIMATED_IMAGE_TOKENS = 25000
export const PROMPT_TOKEN_CHARS = 4

export type SupportedAiModel =
  | 'gpt-5.5'
  | 'gpt-5.4'
  | 'gpt-5.4-mini'
  | 'gpt-5-mini'
  | 'gpt-4o-mini'
  | 'gpt-3.5-turbo'

type ModelPricing = {
  inputUsdPerMillion: number
  /** Input served from OpenAI's prompt cache. Absent for a model that does not cache. */
  cachedInputUsdPerMillion?: number
  outputUsdPerMillion: number
}

// OpenAI standard-tier prices, USD per 1M tokens, checked against
// https://developers.openai.com/api/docs/pricing on 2026-09-19 (#297). gpt-5.5
// and gpt-5.4 are the under-272K-context rates; MAX_PROMPT_CHARS keeps every
// request far below that. tests/credits/model-pricing.test.ts pins these.
const DEFAULT_MODEL_PRICING: Record<string, ModelPricing> = {
  'gpt-5.5': {
    inputUsdPerMillion: 5.00,
    cachedInputUsdPerMillion: 0.50,
    outputUsdPerMillion: 30.00,
  },
  'gpt-5.4': {
    inputUsdPerMillion: 2.50,
    cachedInputUsdPerMillion: 0.25,
    outputUsdPerMillion: 15.00,
  },
  'gpt-5.4-mini': {
    inputUsdPerMillion: 0.75,
    cachedInputUsdPerMillion: 0.075,
    outputUsdPerMillion: 4.50,
  },
  'gpt-5-mini': {
    inputUsdPerMillion: 0.25,
    cachedInputUsdPerMillion: 0.025,
    outputUsdPerMillion: 2.00,
  },
  'gpt-4o-mini': {
    inputUsdPerMillion: 0.15,
    cachedInputUsdPerMillion: 0.075,
    outputUsdPerMillion: 0.60,
  },
  'gpt-3.5-turbo': {
    inputUsdPerMillion: 0.50,
    outputUsdPerMillion: 1.50,
  },
}

// ponytail: prices default to the map above. Override without a code change by
// setting AI_MODEL_PRICING (JSON: model -> {inputUsdPerMillion, outputUsdPerMillion}).
// Moving pricing into a DB-admin table is the follow-up if non-engineers need to edit it.
/** The models a request may name: a model we cannot cost is a model we refuse to call. */
export function pricedModels() {
  return Object.keys(MODEL_PRICING)
}

export function loadModelPricing(
  raw = process.env.AI_MODEL_PRICING
): Record<string, ModelPricing> {
  if (!raw) return DEFAULT_MODEL_PRICING
  try {
    return { ...DEFAULT_MODEL_PRICING, ...JSON.parse(raw) }
  } catch (e) {
    console.error('Invalid AI_MODEL_PRICING env — falling back to default pricing:', e)
    return DEFAULT_MODEL_PRICING
  }
}

const MODEL_PRICING = loadModelPricing()

export class UnpricedModelError extends Error {
  constructor(model: string) {
    super(`AI token pricing is not configured for model: ${model}`)
    this.name = 'UnpricedModelError'
  }
}

export const LaunchOfferSchema = z.object({
  foundingMemberLimit: z.number().int().positive(),
  /** Remaining seats at the founding *price*. Not a credit cohort (ADR-0012). */
  foundingMembersRemaining: z.number().int().nonnegative(),
  monthlyFreeCredits: z.number().int().nonnegative(),
  foundingPriceUsd: z.number().positive(),
  regularPriceUsd: z.number().positive(),
  topUpPriceUsd: z.number().positive(),
  topUpCredits: z.number().int().positive(),
  actionPrice: ActionPriceSchema,
  subscriptionIncludes: z.object({
    unlimitedText: z.literal(true),
    textDailyCap: z.number().int().positive(),
    photoMonthly: z.number().int().positive(),
    premiumMonthly: z.number().int().positive(),
  }),
})
export type LaunchOffer = z.infer<typeof LaunchOfferSchema>

type BillingUsage = {
  promptTokens: number
  /** The part of promptTokens OpenAI served from its prompt cache. */
  cachedPromptTokens?: number
  completionTokens: number
}

type CostMeter = {
  appTokensPerUsd: number
  markupRate: number
  minMarkupTokens: number
}

/** Why an action was refused. Every one is a real, distinguishable cause. */
export type ActionRefusal =
  | 'ai_consent_required'
  | 'ai_consent_unavailable'
  | 'insufficient_credits'
  /** Signed up, but the address is unproven, so the monthly grant is withheld (ADR-0026). */
  | 'email_unverified'
  | 'account_required'
  | 'billing_unavailable'
  | 'account_daily_cap'
  | 'global_ceiling'
  | 'prompt_too_large'
  | 'too_many_images'

export type ActionAuthorization =
  | {
      ok: true
      actionClass: ActionClass
      /** The list price of this action. */
      credits: number
      /** What was actually taken from the balance. Zero when Cloud covered it. */
      charged: number
      coveredBy: 'entitlement' | 'balance'
    }
  | { ok: false; code: ActionRefusal }

export type SubscriptionPhase = 'promo' | 'regular'

export type SubscriptionPricing = {
  promoActive: boolean
  phase: SubscriptionPhase
  priceUsd: number
  topUpPriceUsd: number
  topUpCredits: number
  actionPrice: Record<ActionClass, number>
  foundingMemberLimit: number
  updatedAt?: string | null
}

export type ChargeBreakdown = {
  baseTokens: number
  markupTokens: number
  totalTokens: number
}

type EstimateReserveInput = {
  model: string
  systemPrompt: string
  userPrompt: string | Array<{ type: string; text?: string }>
  maxOutputTokens: number
}

/**
 * Everything needed to price an action, all of it known before the call is made.
 * That is the whole point of ADR-0016: the price does not move with actual usage,
 * so there is nothing to reconcile at settlement.
 */
export type ActionPricingInput = {
  endpoint: string
  model: string
  userPrompt: string | Array<{ type: string; text?: string }>
}

// settle always completes: it either reconciles fully or drains the balance to
// 0 (underfunded). It never fails the request — the AI result is already paid for.
type SettlementResult = { ok: true; chargeTokens: number; adjustmentTokens: number }

// The historical base/markup columns are still written for cost reporting
// (ADR-0016), from these fixed constants. They were once editable settings that
// nothing a user pays ever read; the settings are gone (#304).
const COST_METER: CostMeter = {
  appTokensPerUsd: APP_TOKENS_PER_USD,
  markupRate: MARKUP_RATE,
  minMarkupTokens: MIN_MARKUP_TOKENS,
}

function getPricing(model: string): ModelPricing {
  const pricing = MODEL_PRICING[model as SupportedAiModel]
  if (!pricing) {
    throw new UnpricedModelError(model)
  }
  return pricing
}

export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / PROMPT_TOKEN_CHARS)
}

function userPromptEstimate(userPrompt: EstimateReserveInput['userPrompt']): number {
  if (typeof userPrompt === 'string') {
    return estimateTextTokens(userPrompt)
  }

  return userPrompt.reduce((total, part) => {
    if (part.type === 'text') {
      return total + estimateTextTokens(part.text ?? '')
    }
    if (part.type === 'image_url') {
      return total + ESTIMATED_IMAGE_TOKENS
    }
    return total
  }, 0)
}

export function calculateAiTokenCharge(
  model: string,
  usage: BillingUsage,
  settings: CostMeter = COST_METER
): ChargeBreakdown {
  const openAiCostUsd = calculateOpenAiCostUsd(model, usage)
  const baseRawTokens = openAiCostUsd * settings.appTokensPerUsd
  const markupRawTokens = Math.max(baseRawTokens * settings.markupRate, settings.minMarkupTokens)
  const totalTokens = Math.ceil(baseRawTokens + markupRawTokens)
  const markupTokens = Math.ceil(markupRawTokens)

  return {
    baseTokens: Math.max(0, totalTokens - markupTokens),
    markupTokens,
    totalTokens,
  }
}

export function calculateOpenAiCostUsd(model: string, usage: BillingUsage): number {
  const pricing = getPricing(model)
  // A model that does not cache reports no cached tokens, so its input rate
  // applies to every one of them — exact, not an estimate.
  const cached = Math.min(usage.cachedPromptTokens ?? 0, usage.promptTokens)
  const inputUsd =
    ((usage.promptTokens - cached) / 1_000_000) * pricing.inputUsdPerMillion +
    (cached / 1_000_000) * (pricing.cachedInputUsdPerMillion ?? pricing.inputUsdPerMillion)
  const outputUsd = (usage.completionTokens / 1_000_000) * pricing.outputUsdPerMillion
  return inputUsd + outputUsd
}

export function countImages(userPrompt: ActionPricingInput['userPrompt']): number {
  if (typeof userPrompt === 'string') return 0
  return userPrompt.filter((part) => part.type === 'image_url').length
}

/**
 * Which of the three prices applies. An image beats a premium model: a photo sent
 * to gpt-5.4 is one action, and charging both weights would double-bill a single
 * request. Photo is the cheaper of the two, deliberately — the surface we most
 * want people to use is the one we least want to make expensive.
 */
export function classifyAction(input: ActionPricingInput): ActionClass {
  if (countImages(input.userPrompt) > 0) return 'photo'
  if (PREMIUM_MODELS.includes(input.model)) return 'premium'
  return 'text'
}

/** What the user is charged, in credits. Known before the call, never adjusted after. */
export function priceAction(input: ActionPricingInput): number {
  // Throws UnpricedModelError for a model we cannot cost. A model we cannot cost is
  // a model we must not call: this is the guard that stops an unbudgeted model
  // reaching production behind an env var.
  getPricing(input.model)
  return ACTION_PRICE[classifyAction(input)]
}

/** Total characters of prompt text, images excluded. Bounds one request's cost. */
export function promptChars(input: ActionPricingInput & { systemPrompt?: string }): number {
  const system = input.systemPrompt?.length ?? 0
  if (typeof input.userPrompt === 'string') return system + input.userPrompt.length
  return system + input.userPrompt.reduce((n, part) => n + (part.text?.length ?? 0), 0)
}

export class PromptTooLargeError extends Error {
  constructor(public readonly chars: number) {
    super(`Prompt is ${chars} characters; the limit is ${MAX_PROMPT_CHARS}`)
    this.name = 'PromptTooLargeError'
  }
}

export class TooManyImagesError extends Error {
  constructor(public readonly count: number) {
    super(`Request carries ${count} images; the limit is ${MAX_IMAGES_PER_REQUEST}`)
    this.name = 'TooManyImagesError'
  }
}

export class CostCeilingError extends Error {
  constructor(public readonly scope: 'global_daily' | 'account_daily') {
    super(
      scope === 'global_daily'
        ? 'The daily AI spending ceiling has been reached'
        : 'This account has reached its daily action limit'
    )
    this.name = 'CostCeilingError'
  }
}

/**
 * Request-shape guards, run before a single token is spent. These throw rather
 * than returning a code so a caller cannot forget to check — the billing wrapper
 * turns them into typed refusals, and no silent fallback stands in for them.
 */
export function assertRequestWithinLimits(
  input: ActionPricingInput & { systemPrompt?: string }
): void {
  const images = countImages(input.userPrompt)
  if (images > MAX_IMAGES_PER_REQUEST) throw new TooManyImagesError(images)
  const chars = promptChars(input)
  if (chars > MAX_PROMPT_CHARS) throw new PromptTooLargeError(chars)
}

function normalizeSubscriptionPricing(row: any, promoActiveOverride?: boolean): SubscriptionPricing {
  const promoActive = promoActiveOverride ?? row?.promo_active ?? true
  const priceUsd = promoActive ? PROMO_PRICE_USD : REGULAR_PRICE_USD
  return {
    promoActive,
    phase: promoActive ? 'promo' : 'regular',
    priceUsd,
    // No sellCreditsPerUsd. There is no dollar-to-credit rate any more, only packs
    // — that rate is what drifted twenty-fold away from the meter before ADR-0016,
    // precisely because it was derived from the pack it was meant to justify.
    actionPrice: ACTION_PRICE,
    topUpPriceUsd: TOP_UP_PRICE_USD,
    topUpCredits: TOP_UP_CREDITS,
    foundingMemberLimit: FOUNDING_MEMBER_LIMIT,
    updatedAt: row?.updated_at ?? null,
  }
}

function nextRenewalDate(now = new Date()) {
  const next = new Date(now)
  next.setMonth(next.getMonth() + 1)
  return next.toISOString().slice(0, 10)
}

function subscriptionToClient(row: any) {
  return row ? {
    active: Boolean(row.active),
    pricePhase: row.price_phase as SubscriptionPhase,
    // Always zero since ADR-0016: Cloud includes text AI as an entitlement checked
    // per call, not as a monthly credit allowance. Kept on the wire so an older
    // client reading this field sees "no allowance" rather than undefined.
    monthlyCredits: 0,
    renewalDate: row.renewal_date ?? null,
    lastMonthlyGrantAt: row.last_monthly_grant_at ?? null,
    updatedAt: row.updated_at ?? null,
  } : {
    active: false,
    pricePhase: null,
    monthlyCredits: 0,
    renewalDate: null,
    lastMonthlyGrantAt: null,
    updatedAt: null,
  }
}

function rangeStarts(now = new Date()) {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)

  const week = new Date(today)
  const day = week.getDay()
  const mondayOffset = day === 0 ? -6 : 1 - day
  week.setDate(week.getDate() + mondayOffset)

  const month = new Date(today.getFullYear(), today.getMonth(), 1)

  return {
    today: today.toISOString(),
    thisWeek: week.toISOString(),
    thisMonth: month.toISOString(),
  }
}

/**
 * The database's free-grant state with ADR-0026 applied: an unproven address
 * created after the rule is withheld the monthly grant. Shared by the user's
 * own summary and Admin (#302), so the two can never describe different rules.
 */
function withMonthlyEligibility(
  rawFreeGrant: FreeCreditGrant,
  eligibility: 'eligible' | 'email_unverified',
): FreeCreditGrant {
  return eligibility === 'email_unverified'
    && rawFreeGrant.state !== 'unavailable'
    && !(rawFreeGrant.state === 'available' && rawFreeGrant.kind === 'guest_initial')
    && !(rawFreeGrant.state === 'claimed' && rawFreeGrant.kind === 'guest_initial')
    ? { state: 'email_unverified', kind: 'monthly' }
    : rawFreeGrant
}

/**
 * Midnight UTC of the current day. The daily guards count the UTC day, as
 * ADR-0023 and the cost-guards runbook state; server-local midnight moved
 * the boundary with whatever timezone the host happened to run in (#296).
 */
export function utcDayStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString()
}

/**
 * Where Spend's periods begin (#305): the UTC day, the week from its own UTC
 * Monday (which may fall in last month), and the UTC calendar month.
 */
export function spendPeriodStarts(now = new Date()) {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const sinceMonday = (today.getUTCDay() + 6) % 7
  return {
    today: today.toISOString(),
    thisWeek: new Date(today.getTime() - sinceMonday * 86_400_000).toISOString(),
    thisMonth: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
  }
}

/**
 * The token and cost columns of a ledger row. Unknown usage leaves them null —
 * the row then says the cost is unknown rather than claiming it was free.
 */
function usageColumns(model: string, usage: TokenUsage | null) {
  if (!usage) return { cost_usd: null }
  return {
    prompt_tokens: usage.promptTokens,
    completion_tokens: usage.completionTokens,
    total_tokens: usage.totalTokens,
    cost_usd: calculateOpenAiCostUsd(model, usage),
  }
}

const GRANT_REASONS = ['guest_initial_grant', 'monthly_free_refill']

/** What a ledger row is. One place, so the Ledger's filter and its labels agree. */
function ledgerKind(row: { model: string | null; reason: string | null }) {
  if (row.reason?.startsWith('refund_failed_call')) return 'refund' as const
  if (row.reason && GRANT_REASONS.includes(row.reason)) return 'grant' as const
  if (row.reason === 'admin_balance_set') return 'admin' as const
  if (row.model) return 'ai' as const
  return 'other' as const
}

export const Credits = {
  APP_TOKENS_PER_USD,
  MARKUP_RATE,
  MIN_MARKUP_TOKENS,
  MIN_RESERVE_TOKENS,
  ACTION_PRICE,
  PROMO_PRICE_USD,
  REGULAR_PRICE_USD,
  TOP_UP_PRICE_USD,
  TOP_UP_CREDITS,
  FOUNDING_MEMBER_LIMIT,
  MONTHLY_FREE_CREDITS,
  GUEST_INITIAL_CREDITS,
  SUB_TEXT_DAILY_CAP,
  SUB_PHOTO_MONTHLY_CAP,
  SUB_PREMIUM_MONTHLY_CAP,
  FREE_DAILY_ACTION_CAP,
  GLOBAL_DAILY_COST_CEILING_USD,
  classifyAction,
  priceAction,
  async getSubscriptionPricing(userId?: string): Promise<SubscriptionPricing> {
    const [settings, subscription, foundingMembersClaimed] = await Promise.all([
      db.getCreditSubscriptionSettings(),
      userId ? db.getUserCreditSubscription(userId) : Promise.resolve(null),
      db.getFoundingPriceMemberCount(),
    ])

    const foundingOfferAvailable =
      (settings?.promo_active ?? true) &&
      foundingMembersClaimed < FOUNDING_MEMBER_LIMIT
    const promoActive = subscription
      ? subscription.active && subscription.price_phase === 'promo'
      : foundingOfferAvailable

    return normalizeSubscriptionPricing(settings, promoActive)
  },

  async getLaunchOffer(): Promise<LaunchOffer> {
    const foundingMembersClaimed = await db.getFoundingPriceMemberCount()
    const foundingMembersRemaining = Math.max(FOUNDING_MEMBER_LIMIT - foundingMembersClaimed, 0)
    return LaunchOfferSchema.parse({
      foundingMemberLimit: FOUNDING_MEMBER_LIMIT,
      foundingMembersRemaining,
      monthlyFreeCredits: MONTHLY_FREE_CREDITS,
      foundingPriceUsd: PROMO_PRICE_USD,
      regularPriceUsd: REGULAR_PRICE_USD,
      topUpPriceUsd: TOP_UP_PRICE_USD,
      topUpCredits: TOP_UP_CREDITS,
      actionPrice: ACTION_PRICE,
      subscriptionIncludes: {
        unlimitedText: true,
        textDailyCap: SUB_TEXT_DAILY_CAP,
        photoMonthly: SUB_PHOTO_MONTHLY_CAP,
        premiumMonthly: SUB_PREMIUM_MONTHLY_CAP,
      },
    })
  },

  /**
   * Grants a claimed free account MONTHLY_FREE_CREDITS on its first AI action of
   * the calendar month. The RPC owns identity, subscription and month eligibility
   * as one atomic decision, and writes the grant and its ledger row together.
   * Failures throw so callers cannot mistake an unavailable refill for an
   * already-claimed one (ADR-0017).
   */
  async applyMonthlyFreeRefill(userId: string) {
    return db.claimMonthlyFreeCredits(userId, MONTHLY_FREE_CREDITS)
  },

  /**
   * Whether this account may draw the recurring monthly grant (ADR-0026).
   *
   * Only the monthly grant is gated. A Guest's once-ever ten are untouched —
   * they are already held to one per network per day (ADR-0023), and they are
   * how someone tries the app before deciding to sign up at all. What is worth
   * farming is the fifteen that arrive every month forever, and an address
   * nobody has proven is the cheap half of minting an account to farm them.
   *
   * Accounts that predate the rule are eligible regardless. Deliberately keyed
   * to `created_at` rather than to backfilling `email_verified_at`: that column
   * is also what lets someone reset their password, so stamping old addresses
   * as proven to protect their credits would hand out account recovery on
   * addresses nobody ever proved. The two must not be conflated.
   */
  async monthlyGrantEligibility(
    account: { email: string | null; email_verified_at?: string | null; created_at?: string | null },
  ): Promise<'eligible' | 'email_unverified'> {
    if (account.email === null) return 'eligible'
    if (account.email_verified_at != null) return 'eligible'

    const createdAt = account.created_at ? Date.parse(account.created_at) : NaN
    // An unreadable creation date must not lock someone out of their allowance
    // over a parsing problem. The gate exists to stop new farmed accounts, and
    // a row we cannot date is not evidence of one.
    if (!Number.isFinite(createdAt)) return 'eligible'
    if (createdAt < VERIFICATION_REQUIRED_FROM.getTime()) return 'eligible'

    return 'email_unverified'
  },

  /**
   * One account's free-allowance state for Admin (#302): the database rule's
   * answer with the verification rule applied. A read that failed (null) is
   * unavailable, never a guessed state.
   */
  async freeAllowanceFor(
    account: { email: string | null; email_verified_at?: string | null; created_at?: string | null },
    rawFreeGrant: FreeCreditGrant | null,
  ): Promise<FreeCreditGrant> {
    if (!rawFreeGrant) return { state: 'unavailable', reason: 'Could not read free action entitlement.' }
    return withMonthlyEligibility(rawFreeGrant, await this.monthlyGrantEligibility(account))
  },

  /**
   * Resolve the lazy free grant from the durable account identity. The chosen RPC
   * rechecks identity atomically. If Claim wins after the read, the Guest RPC
   * reports `not_guest` and we continue through the monthly account grant.
   */
  async applyFreeGrant(userId: string) {
    const account = await db.getUserById(userId)
    if (account.email === null) {
      const guestGrant = await db.claimGuestInitialCredits(userId, GUEST_INITIAL_CREDITS)
      if (guestGrant.status !== 'not_guest') return guestGrant
    }

    // Checked before the RPC rather than inside it, so the grant and the summary
    // read share one copy of the rule and cannot drift apart. Someone who
    // verifies between this check and their next action simply retries and is
    // granted — the race costs a retry, never an allowance.
    if (await this.monthlyGrantEligibility(account) === 'email_unverified') {
      return { status: 'email_unverified' as const, balance: await db.getCreditBalance(userId) }
    }

    return this.applyMonthlyFreeRefill(userId)
  },

  async updateSubscriptionPricing(input: { promoActive: boolean }): Promise<SubscriptionPricing> {
    await db.updateCreditSubscriptionSettings({
      promo_active: input.promoActive,
    })
    return this.getSubscriptionPricing()
  },

  /**
   * Decides — before any tokens are spent — whether this action may run, what it
   * costs, and who pays for it. One call so a caller cannot check three guards and
   * forget the fourth; a typed result rather than a throw so every refusal is
   * explicit at the call site.
   *
   * Order matters. Consent first, before any grant or charge is touched. Request
   * shape follows, then the global ceiling, account daily cap, identity/free
   * grant, and finally balance.
   */
  /**
   * Every refusal is recorded by its code (#307), in its own table: a refusal
   * is never a charge and never counts toward a cap. A refusal that cannot be
   * recorded is still the answer; the failure is logged, not hidden.
   */
  async authorizeAction(
    userId: string,
    input: ActionPricingInput & { systemPrompt?: string }
  ): Promise<ActionAuthorization> {
    const decision = await this.decideAction(userId, input)
    if (!decision.ok) {
      try {
        await db.recordAiRefusal({ userId, code: decision.code, endpoint: input.endpoint })
      } catch (error) {
        console.error(`Could not record the ${decision.code} refusal:`, error)
      }
    }
    return decision
  },

  async decideAction(
    userId: string,
    input: ActionPricingInput & { systemPrompt?: string }
  ): Promise<ActionAuthorization> {
    try {
      const consent = await AiConsent.getStatus(userId)
      if (consent.state !== 'accepted') {
        return { ok: false, code: 'ai_consent_required' }
      }
    } catch (error) {
      console.error('AI consent read is unavailable:', error)
      return { ok: false, code: 'ai_consent_unavailable' }
    }

    let actionClass: ActionClass
    let credits: number
    try {
      assertRequestWithinLimits(input)
      actionClass = classifyAction(input)
      credits = priceAction(input)
    } catch (error) {
      if (error instanceof TooManyImagesError) return { ok: false, code: 'too_many_images' }
      if (error instanceof PromptTooLargeError) return { ok: false, code: 'prompt_too_large' }
      throw error
    }

    const dayStart = utcDayStart()
    const spentToday = await db.sumAiCostUsdSince(dayStart)
    if (spentToday >= GLOBAL_DAILY_COST_CEILING_USD) {
      console.error(
        `AI refused: global daily ceiling reached ($${spentToday.toFixed(2)} of ` +
        `$${GLOBAL_DAILY_COST_CEILING_USD})`
      )
      return { ok: false, code: 'global_ceiling' }
    }

    const actionsToday = await db.countUserActionsSince(userId, dayStart)
    if (actionsToday >= FREE_DAILY_ACTION_CAP) {
      return { ok: false, code: 'account_daily_cap' }
    }

    // Premium covers text up to a daily fair-use cap (ADR-0028). Past the cap, and
    // for photo and premium-model actions, it falls through to the balance.
    try {
      const premium = await Premium.read(userId)
      if (premium.active && actionClass === 'text') {
        const textToday = await db.countUserActionsSince(userId, dayStart, 'text')
        if (textToday < SUB_TEXT_DAILY_CAP) {
          return { ok: true, actionClass, credits, charged: 0, coveredBy: 'entitlement' }
        }
      }
    } catch (error) {
      console.error('Premium read is unavailable:', error)
      return { ok: false, code: 'billing_unavailable' }
    }

    let accountState: Awaited<ReturnType<typeof this.applyFreeGrant>>
    try {
      accountState = await this.applyFreeGrant(userId)
    } catch (error) {
      console.error('Free action grant eligibility is unavailable:', error)
      return { ok: false, code: 'billing_unavailable' }
    }

    if (accountState.status === 'not_claimed') {
      return { ok: false, code: 'account_required' }
    }

    // Older databases can still report this state during a rolling deploy. In
    // free v1, Cloud is a sync entitlement only; AI continues to spend the
    // account's balance, as set in Admin.

    // Reserved first even when the monthly grant was withheld: credits already
    // held are theirs. Someone who claimed a Guest account still has whatever
    // was left of their ten, and confiscating that to enforce a rule about the
    // *next* fifteen would take something already given.
    const reserved = await this.reserve(userId, credits)
    if (!reserved) {
      // Only now is the unproven address the thing actually standing in the way,
      // and it is the one a person can do something about. Answering
      // "insufficient credits" here would describe the symptom and hide the fix.
      if (accountState.status === 'email_unverified') {
        return { ok: false, code: 'email_unverified' }
      }
      return { ok: false, code: 'insufficient_credits' }
    }
    return { ok: true, actionClass, credits, charged: credits, coveredBy: 'balance' }
  },

  calculateCharge: calculateAiTokenCharge,

  async getBalance(userId: string): Promise<number> {
    return db.getCreditBalance(userId)
  },

  async getCreditSummary(userId: string) {
    const freeGrantPromise: Promise<FreeCreditGrant> = db
      .getFreeCreditGrant(userId, GUEST_INITIAL_CREDITS, MONTHLY_FREE_CREDITS)
      .catch((error) => {
        console.error('Free action entitlement read is unavailable:', error)
        return {
          state: 'unavailable' as const,
          reason: 'Could not read free action entitlement.',
        }
      })
    const eligibilityPromise = db.getUserById(userId)
      .then(account => this.monthlyGrantEligibility(account))
      // An unreadable account is not an unverified one. Let the RPC's own answer
      // stand rather than inventing a refusal from a failed read.
      .catch(() => 'eligible' as const)

    const [balance, buckets, subscription, pricing, monthLogs, rawFreeGrant, eligibility, premium] = await Promise.all([
      db.getCreditBalance(userId),
      db.getCreditBuckets(userId),
      db.getUserCreditSubscription(userId),
      this.getSubscriptionPricing(userId),
      db.getUsageLogsSince(rangeStarts().thisMonth),
      freeGrantPromise,
      eligibilityPromise,
      Premium.read(userId),
    ])

    // The RPC does not know about verification, so the rule is applied here —
    // the same call the grant path makes, so the two cannot drift.
    const freeGrant = withMonthlyEligibility(rawFreeGrant, eligibility)
    const usedThisMonth = monthLogs
      .filter((log: any) => log.user_id === userId && Number(log.credits_delta ?? 0) < 0)
      .reduce((sum: number, log: any) => sum + Math.abs(Number(log.credits_delta ?? 0)), 0)
    const subscriptionBalance = Number(buckets?.subscription_balance ?? 0)
    const effectivePricing = subscription
      ? subscription.active
        ? {
            ...pricing,
            promoActive: subscription.price_phase === 'promo',
            phase: subscription.price_phase as SubscriptionPhase,
            priceUsd: subscription.price_phase === 'promo' ? PROMO_PRICE_USD : REGULAR_PRICE_USD,
          }
        : {
            ...pricing,
            promoActive: false,
            phase: 'regular' as const,
            priceUsd: REGULAR_PRICE_USD,
          }
      : pricing

    return CreditSummarySchema.parse({
      balance,
      subscriptionBalance,
      topupBalance: Number(buckets?.topup_balance ?? Math.max(balance - subscriptionBalance, 0)),
      usedThisMonth,
      freeGrant,
      // What Cloud covered this month, per capped class. A subscriber has no credit
      // allowance to report — the subscription stopped selling credits in ADR-0016.
      entitlementUsed: {
        photo: await db.countUserActionsSince(userId, rangeStarts().thisMonth, 'photo'),
        premium: await db.countUserActionsSince(userId, rangeStarts().thisMonth, 'premium'),
        photoCap: SUB_PHOTO_MONTHLY_CAP,
        premiumCap: SUB_PREMIUM_MONTHLY_CAP,
      },
      pricing: effectivePricing,
      subscription: subscriptionToClient(subscription),
      premium: { ...premium, textDailyCap: SUB_TEXT_DAILY_CAP },
    })
  },

  // Atomic — backed by the `reserve_credits` Postgres function (see migration).
  // No read-then-write: the DB does the check-and-decrement in one statement.
  async reserve(userId: string, cost: number): Promise<boolean> {
    const newBalance = await db.reserveCredits(userId, cost)
    return newBalance !== null
  },

  // Reverses an unlogged reserve hold. reserve() moves the balance without
  // writing a ledger row, so the refund must NOT write a balance-affecting row
  // either — otherwise SUM(credits_delta) drifts from the real balance on every
  // failed call. We write a 0-delta row purely as an audit trace of the attempt.
  async refundReserve(userId: string, amount: number, reason: string): Promise<void> {
    await db.grantCredits(userId, amount)
    await db.insertUsageLog({ user_id: userId, credits_delta: 0, reason })
  },

  /**
   * Records what happened. Since ADR-0016 the price was fixed before the call, so
   * there is nothing to reconcile here: the row exists to record COST, in its own
   * units, beside the PRICE that was already taken.
   *
   * `credits_delta` is what the user paid. `cost_usd`, `base_tokens` and
   * `markup_tokens` are what it cost us. They are different currencies in one row
   * and must never be summed together.
   *
   * The reserve/adjust/settle reconciliation this replaced — including the branch
   * that drained a balance to zero to cover an overage — existed only because the
   * charge was derived from usage after the fact. It cannot happen now.
   */
  async settleAction(
    userId: string,
    authorization: Extract<ActionAuthorization, { ok: true }>,
    /** Null when OpenAI reported no usage: the cost is then unknown, never 0. */
    usage: TokenUsage | null,
    meta: { endpoint: string; model: string }
  ): Promise<void> {
    const charge = usage ? calculateAiTokenCharge(meta.model, usage) : null

    await db.insertUsageLog({
      user_id: userId,
      endpoint: meta.endpoint,
      model: meta.model,
      action_class: authorization.actionClass,
      ...usageColumns(meta.model, usage),
      // `|| 0` keeps a covered action at 0 rather than -0: a signed zero in a
      // ledger is a question every later reader has to stop and answer.
      credits_delta: -authorization.charged || 0,
      base_tokens: charge?.baseTokens,
      markup_tokens: charge?.markupTokens,
      estimated: false,
      reason: authorization.coveredBy === 'entitlement'
        ? 'covered_by_subscription'
        : usage ? undefined : 'cost_unknown',
    })
  },

  /**
   * Returns an authorized action's credits after a failed call. An entitlement
   * action took nothing, so there is nothing to give back — but the attempt is
   * still logged, because a failure we cannot see is a failure we cannot fix.
   */
  async refundAction(
    userId: string,
    authorization: Extract<ActionAuthorization, { ok: true }>,
    reason: string,
    /**
     * The call that failed. OpenAI bills a reply that broke its schema or came
     * back empty, so what it spent is recorded even though the user pays
     * nothing (#295); the ceiling and Admin would otherwise never see it.
     */
    call: { endpoint: string; model: string; usage: TokenUsage | null },
  ): Promise<void> {
    if (authorization.charged > 0) {
      await db.grantCredits(userId, authorization.charged)
    }
    // A zero-delta row: reserve() moved the balance without a ledger row, so a
    // balance-affecting refund row here would drift SUM(credits_delta) from the
    // real balance on every failed call.
    await db.insertUsageLog({
      user_id: userId,
      endpoint: call.endpoint,
      model: call.model,
      action_class: authorization.actionClass,
      ...usageColumns(call.model, call.usage),
      credits_delta: 0,
      reason: call.usage ? reason : `${reason}_cost_unknown`,
    })
  },

  // Adds credits (signup seed, manual top-up, refund-on-fail) and logs a
  // positive-delta ledger entry.
  async grant(userId: string, amount: number, reason: string): Promise<void> {
    await db.grantCredits(userId, amount)
    await db.insertUsageLog({
      user_id: userId,
      credits_delta: amount,
      reason,
    })
  },

  /**
   * `grantMonthlyCredits` is retained in the signature and ignored: Cloud no longer
   * grants credits (ADR-0016). Callers are left in place so the admin surface keeps
   * working; the parameter is removed when they are next touched.
   */
  async activateSubscription(userId: string, input: { active: boolean; grantMonthlyCredits?: boolean }) {
    const [eligiblePricing, existingSubscription] = await Promise.all([
      this.getSubscriptionPricing(userId),
      db.getUserCreditSubscription(userId),
    ])
    // The founding price remains locked while continuously subscribed. Once a
    // subscription has been deactivated, a later reactivation uses the regular
    // price even if the account originally belonged to the founding cohort.
    const pricing = input.active && existingSubscription && !existingSubscription.active
      ? normalizeSubscriptionPricing(null, false)
      : eligiblePricing
    const renewalDate = input.active ? nextRenewalDate() : null
    const previousBalance = await db.getCreditBalance(userId)

    const subscription = await db.upsertUserCreditSubscription({
      user_id: userId,
      active: input.active,
      price_phase: pricing.phase,
      monthly_credits: 0,
      renewal_date: renewalDate,
      last_monthly_grant_at: null,
    })

    // No credit grant. Cloud sells the day on every device and includes text AI as
    // an entitlement checked per call, not as a balance handed over once a month.
    const balance = previousBalance

    return {
      subscription: subscriptionToClient(subscription),
      balance,
      pricing,
    }
  },

  /**
   * Grants whole packs. `dollars` is an audit label, never a rate: multiplying
   * dollars by a credits-per-dollar figure is exactly how the sale unit drifted
   * twenty-fold from the cost meter before ADR-0016.
   */
  async grantTopUp(userId: string, dollars: number) {
    const pricing = await this.getSubscriptionPricing()
    const packs = Math.max(1, Math.round(dollars / TOP_UP_PRICE_USD))
    const credits = packs * TOP_UP_CREDITS
    const previousBalance = await db.getCreditBalance(userId)
    const balance = await db.grantCredits(userId, credits)
    await db.insertUsageLog({
      user_id: userId,
      credits_delta: credits,
      reason: `topup_${pricing.phase}_${dollars}_usd`,
      balance_before: previousBalance,
      balance_after: balance,
    })
    return { balance, credits, dollars, pricing }
  },

  /**
   * An absolute balance, applied only if the balance is still `expected` — the
   * one the administrator was shown. A spend or grant that landed in between
   * makes it a conflict rather than being silently overwritten (#299).
   */
  async setBalance(
    userId: string,
    input: { expected: number; balance: number; actorId: string; note?: string | null },
  ): Promise<
    | { status: 'applied'; balance: number; delta: number }
    | { status: 'conflict'; currentBalance: number }
  > {
    const result = await db.adminSetCreditBalance({
      userId,
      expected: input.expected,
      balance: input.balance,
      actorId: input.actorId,
      note: input.note ?? null,
    })
    return result.status === 'applied'
      ? { status: 'applied', balance: result.balance, delta: result.balance - input.expected }
      : { status: 'conflict', currentBalance: result.balance }
  },

  /** Spend for today, this week and this month, each one database aggregate (#305). */
  async getSpend(includeTest: boolean): Promise<AdminSpend> {
    const starts = spendPeriodStarts()
    const [today, thisWeek, thisMonth] = await Promise.all([
      db.adminSpendSummary(starts.today, includeTest),
      db.adminSpendSummary(starts.thisWeek, includeTest),
      db.adminSpendSummary(starts.thisMonth, includeTest),
    ])
    return AdminSpendSchema.parse({ today, thisWeek, thisMonth })
  },

  /**
   * One page of the Ledger (#306): each row in signed actions, with the cost
   * that was recorded, the person's name, and who made an admin change.
   */
  async getLedger(input: { userId?: string; kind: LedgerFilter; offset: number; limit: number }): Promise<LedgerPage> {
    const rows = await db.adminLedgerRows(input)
    const people = await db.getUsersByIds([
      ...rows.map(row => row.user_id),
      ...rows.flatMap(row => (row.actor_user_id ? [row.actor_user_id] : [])),
    ])
    const byId = new Map(people.map(person => [person.id, person]))
    return LedgerPageSchema.parse({
      rows: rows.map(row => {
        const kind = ledgerKind(row)
        const person = byId.get(row.user_id)
        return {
          id: row.id,
          createdAt: row.created_at,
          userId: row.user_id,
          userEmail: person?.email ?? null,
          userName: person?.name ?? null,
          kind,
          endpoint: row.endpoint,
          model: row.model,
          actionClass: row.action_class,
          reason: row.reason,
          creditsDelta: row.credits_delta,
          balanceAfter: row.balance_after,
          costUsd: row.cost_usd == null ? null : Number(row.cost_usd),
          costUnknown: (kind === 'ai' || kind === 'refund') && row.cost_usd == null,
          actorEmail: row.actor_user_id ? byId.get(row.actor_user_id)?.email ?? null : null,
          legacyUnit: row.model != null && row.action_class == null && row.credits_delta !== 0,
        }
      }),
      nextOffset: rows.length === input.limit ? input.offset + input.limit : null,
    })
  },
}
