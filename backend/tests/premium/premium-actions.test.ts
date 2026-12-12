jest.mock('../../src/supabase-client', () => ({
  db: {
    getLatestAiConsentDecision: jest.fn().mockResolvedValue({
      decision: 'accepted',
      disclosure_version: '2026-09-28.openai.v1',
      created_at: '2026-09-28T10:00:00.000Z',
    }),
    sumAiCostUsdSince: jest.fn().mockResolvedValue(0),
    recordAiRefusal: jest.fn().mockResolvedValue(undefined),
    countUserActionsSince: jest.fn().mockResolvedValue(0),
    getPremiumEntitlement: jest.fn(),
    getUserById: jest.fn().mockResolvedValue({ email: 'a@example.com', email_verified_at: '2026-10-01T00:00:00Z' }),
    claimMonthlyFreeCredits: jest.fn().mockResolvedValue({ status: 'already_granted', balance: 3 }),
    reserveCredits: jest.fn().mockResolvedValue(2),
  },
}))

import { db } from '../../src/supabase-client'
import { Credits } from '../../src/credits'

const mockDb = db as jest.Mocked<typeof db>
const text = { endpoint: 'ai-chat', model: 'gpt-5.4-mini', userPrompt: 'call Dana tomorrow' }
const future = new Date(Date.now() + 86_400_000).toISOString()

beforeEach(() => {
  jest.clearAllMocks()
  mockDb.countUserActionsSince.mockResolvedValue(0)
})

it('Premium covers a text action without touching the balance', async () => {
  mockDb.getPremiumEntitlement.mockResolvedValue({ expires_at: future })
  const decision = await Credits.authorizeAction('user-1', text)
  expect(decision).toEqual({ ok: true, actionClass: 'text', credits: 1, charged: 0, coveredBy: 'entitlement' })
  expect(mockDb.reserveCredits).not.toHaveBeenCalled()
})

it('past the daily fair-use cap Premium falls through to the balance', async () => {
  mockDb.getPremiumEntitlement.mockResolvedValue({ expires_at: future })
  mockDb.countUserActionsSince.mockImplementation(async (_u, _s, cls) => cls === 'text' ? Credits.SUB_TEXT_DAILY_CAP : 0)
  const decision = await Credits.authorizeAction('user-1', text)
  expect(decision).toMatchObject({ ok: true, coveredBy: 'balance', charged: 1 })
})

it('an expired Premium is charged like a free account', async () => {
  mockDb.getPremiumEntitlement.mockResolvedValue({ expires_at: '2020-01-01T00:00:00Z' })
  const decision = await Credits.authorizeAction('user-1', text)
  expect(decision).toMatchObject({ ok: true, coveredBy: 'balance' })
})

it('a Premium read that fails is unavailable, never free or charged', async () => {
  mockDb.getPremiumEntitlement.mockRejectedValue(new Error('db down'))
  const decision = await Credits.authorizeAction('user-1', text)
  expect(decision).toEqual({ ok: false, code: 'billing_unavailable' })
  expect(mockDb.reserveCredits).not.toHaveBeenCalled()
})
