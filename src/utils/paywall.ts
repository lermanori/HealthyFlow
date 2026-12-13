import CreditContracts, { type ReadableCreditSummary } from '../../backend/src/credit-contracts'
import { availableActionCount } from './creditAvailability'

const { FREE_PACKAGE_SIZE } = CreditContracts

/** Share of the free package used at which Premium is offered. */
export const PAYWALL_SHARE = 0.8

export type PaywallMoment = { used: number; size: number; kind: keyof typeof FREE_PACKAGE_SIZE }

/**
 * Whether this account has used at least 80% of its free package.
 *
 * Null whenever the answer is not "offer Premium": already Premium, an
 * unreadable entitlement (which must never look like a used-up one), or an
 * unproven address, whose fix is to verify rather than to pay.
 */
export function paywallMoment(summary: Omit<ReadableCreditSummary, 'premium'> & { premium: ReadableCreditSummary['premium'] }): PaywallMoment | null {
  if (summary.premium?.active) return null
  const grant = summary.freeGrant
  if (grant.state === 'unavailable' || grant.state === 'email_unverified') return null
  const available = availableActionCount(summary)
  if (available === null) return null
  const kind = grant.kind
  const size = FREE_PACKAGE_SIZE[kind]
  const used = Math.min(size, Math.max(0, size - available))
  return used / size >= PAYWALL_SHARE ? { used, size, kind } : null
}

/** Where "already offered" is remembered: per month for an account, once for a Guest. */
export function paywallSeenKey(moment: PaywallMoment, now = new Date()): string {
  const base = `healthyflow-paywall-80:${moment.kind}`
  if (moment.kind === 'guest_initial') return base
  return `${base}:${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

const TRIAL_UNITS: Record<string, string> = { DAY: 'day', WEEK: 'week', MONTH: 'month', YEAR: 'year' }

/**
 * The free trial this buyer would get, e.g. "1 month", or null when there is none
 * to promise: no offer, a paid one, or a buyer Apple no longer counts as eligible.
 */
export function freeTrialLength(
  intro: { price: number; cycles: number; periodUnit: string; periodNumberOfUnits: number } | null,
  eligible: boolean,
): string | null {
  const unit = intro ? TRIAL_UNITS[intro.periodUnit] : undefined
  if (!intro || !eligible || intro.price !== 0 || !unit) return null
  const count = intro.periodNumberOfUnits * Math.max(1, intro.cycles)
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}

/** What the buyer agrees to: the free trial first when there is one, then the price that renews. */
export function paywallTerms(plan: { price: string; period: string; trial: string | null }): string {
  const billing = `${plan.price} per ${plan.period}`
  return `${plan.trial ? `Free for ${plan.trial}, then ${billing}` : billing}, charged to your Apple ID. `
    + `Renews automatically unless cancelled at least 24 hours before the ${plan.trial ? 'trial or the ' : ''}period ends. `
    + 'Manage or cancel in your Apple ID settings.'
}
