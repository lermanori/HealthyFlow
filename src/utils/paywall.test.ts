import test from 'node:test'
import assert from 'node:assert/strict'
import { freeTrialLength, paywallMoment, paywallTerms } from './paywall'

const base = {
  balance: 0,
  subscriptionBalance: 0,
  topupBalance: 0,
  usedThisMonth: 0,
  entitlementUsed: { photo: 0, premium: 0, photoCap: 100, premiumCap: 50 },
  pricing: {
    promoActive: false, phase: 'regular' as const, priceUsd: 19, topUpPriceUsd: 5, topUpCredits: 300,
    actionPrice: { text: 1, photo: 5, premium: 10 }, foundingMemberLimit: 100,
  },
  subscription: { active: false, pricePhase: null, monthlyCredits: 0, renewalDate: null, lastMonthlyGrantAt: null, updatedAt: null },
  premium: { active: false, expiresAt: null, textDailyCap: 100 },
}
const monthly = (balance: number) => ({ ...base, balance, freeGrant: { state: 'claimed' as const, kind: 'monthly' as const, nextAvailableAt: '2027-01-01T00:00:00.000Z' } })

test('a claimed account sees it at 12 of 15 used', () => {
  assert.deepEqual(paywallMoment(monthly(3)), { used: 12, size: 15, kind: 'monthly' })
})

test('11 of 15 used is not yet the moment', () => {
  assert.equal(paywallMoment(monthly(4)), null)
})

test('a Guest sees it at 8 of 10 used', () => {
  const guest = { ...base, balance: 2, freeGrant: { state: 'claimed' as const, kind: 'guest_initial' as const, nextAvailableAt: null } }
  assert.deepEqual(paywallMoment(guest), { used: 8, size: 10, kind: 'guest_initial' })
})

test('an unspent monthly grant counts as available', () => {
  const fresh = { ...base, freeGrant: { state: 'available' as const, credits: 15, kind: 'monthly' as const } }
  assert.equal(paywallMoment(fresh), null)
})

test('Premium never sees it', () => {
  assert.equal(paywallMoment({ ...monthly(0), premium: { ...base.premium, active: true } }), null)
})

test('an unreadable entitlement never looks like a used-up one', () => {
  assert.equal(paywallMoment({ ...base, freeGrant: { state: 'unavailable' as const, reason: 'x' } }), null)
})

test('an unverified address is asked to verify, not to pay', () => {
  assert.equal(paywallMoment({ ...base, freeGrant: { state: 'email_unverified' as const, kind: 'monthly' as const } }), null)
})

test('extra granted actions above the package push it back', () => {
  assert.equal(paywallMoment(monthly(40)), null)
})

test('the 80% nudge is offered once per month, and once ever for a Guest', async () => {
  const { paywallSeenKey } = await import('./paywall')
  const now = new Date('2026-12-12T10:00:00Z')
  assert.equal(paywallSeenKey({ used: 12, size: 15, kind: 'monthly' }, now), 'healthyflow-paywall-80:monthly:2026-12')
  assert.equal(paywallSeenKey({ used: 8, size: 10, kind: 'guest_initial' }, now), 'healthyflow-paywall-80:guest_initial')
})

// Apple's free month must be told before the purchase: its length and the price after it.
const freeMonth = { price: 0, priceString: '$0.00', cycles: 1, period: 'P1M', periodUnit: 'MONTH', periodNumberOfUnits: 1 }

test('an eligible buyer is told the free month and the price after it', () => {
  assert.equal(
    paywallTerms({ price: '$7.99', period: 'month', trial: freeTrialLength(freeMonth, true) }),
    'Free for 1 month, then $7.99 per month, charged to your Apple ID. Renews automatically unless cancelled at least 24 hours before the trial or the period ends. Manage or cancel in your Apple ID settings.',
  )
})

test('no free trial is promised to someone who already had one, or when the offer is not free', () => {
  assert.equal(freeTrialLength(freeMonth, false), null)
  assert.equal(freeTrialLength({ ...freeMonth, price: 0.99 }, true), null)
  assert.equal(freeTrialLength(null, true), null)
})

test('a longer trial is counted in its own unit', () => {
  assert.equal(freeTrialLength({ ...freeMonth, periodUnit: 'WEEK', periodNumberOfUnits: 2 }, true), '2 weeks')
})

test('without a trial the terms are the plain renewal', () => {
  assert.equal(
    paywallTerms({ price: '$7.99', period: 'month', trial: null }),
    '$7.99 per month, charged to your Apple ID. Renews automatically unless cancelled at least 24 hours before the period ends. Manage or cancel in your Apple ID settings.',
  )
})
