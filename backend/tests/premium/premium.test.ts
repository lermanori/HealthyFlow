import request from 'supertest'
import jwt from 'jsonwebtoken'
import { app } from '../../src/index'
import { db } from '../../src/supabase-client'

jest.mock('../../src/supabase-client', () => ({
  db: {
    upsertPremiumEntitlement: jest.fn().mockResolvedValue(undefined),
    recordRevenueCatEvent: jest.fn().mockResolvedValue(undefined),
    getPremiumEntitlement: jest.fn(),
  },
}))

const mockDb = db as jest.Mocked<typeof db>
const USER = '3f1c2b9e-6a1d-4c8e-9a51-2d7e0b4c1a99'
const originalEnv = { ...process.env }
let fetchMock: jest.SpyInstance

function subscriber(expires: string | null) {
  return {
    subscriber: {
      entitlements: expires === null ? {} : {
        pro: { expires_date: expires, product_identifier: 'healthyflow_pro_monthly' },
      },
    },
  }
}

function webhook(event: Record<string, unknown>, auth = 'Bearer test-webhook-secret') {
  return request(app).post('/api/premium/revenuecat')
    .set('Authorization', auth)
    .send({ api_version: '1.0', event: { id: 'evt-1', type: 'INITIAL_PURCHASE', app_user_id: USER, ...event } })
}

beforeEach(() => {
  jest.clearAllMocks()
  process.env.REVENUECAT_WEBHOOK_AUTH = 'Bearer test-webhook-secret'
  process.env.REVENUECAT_SECRET_KEY = 'sk_test'
  fetchMock = jest.spyOn(global, 'fetch')
})
afterEach(() => {
  fetchMock.mockRestore()
  process.env = { ...originalEnv }
})

describe('RevenueCat webhook', () => {
  it('refuses a call without the shared authorization and writes nothing', async () => {
    const res = await webhook({}, 'Bearer wrong')
    expect(res.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mockDb.upsertPremiumEntitlement).not.toHaveBeenCalled()
  })

  it('stores what RevenueCat says now, not what the event claims', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(subscriber('2027-01-12T10:00:00Z')), { status: 200 }))
    const res = await webhook({ type: 'CANCELLATION' })
    expect(res.status).toBe(200)
    expect(fetchMock.mock.calls[0][0]).toBe(`https://api.revenuecat.com/v1/subscribers/${USER}`)
    expect(mockDb.upsertPremiumEntitlement).toHaveBeenCalledWith({
      user_id: USER,
      expires_at: '2027-01-12T10:00:00.000Z',
      product_id: 'healthyflow_pro_monthly',
    })
    expect(mockDb.recordRevenueCatEvent).toHaveBeenCalledWith(expect.objectContaining({ event_id: 'evt-1', type: 'CANCELLATION' }))
  })

  it('records no entitlement as expired now', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(subscriber(null)), { status: 200 }))
    await webhook({ type: 'EXPIRATION' })
    expect(mockDb.upsertPremiumEntitlement).toHaveBeenCalledWith({ user_id: USER, expires_at: null, product_id: null })
  })

  it('answers 503 so RevenueCat retries when it cannot be read', async () => {
    fetchMock.mockResolvedValue(new Response('down', { status: 500 }))
    const res = await webhook({})
    expect(res.status).toBe(503)
    expect(mockDb.upsertPremiumEntitlement).not.toHaveBeenCalled()
  })

  it('ignores an anonymous RevenueCat id', async () => {
    const res = await webhook({ app_user_id: '$RCAnonymousID:abc' })
    expect(res.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refreshes both sides of a transfer', async () => {
    const other = '9b2e1f3a-1c4d-4e5f-8a6b-7c8d9e0f1a2b'
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(subscriber(null)), { status: 200 }))
    await webhook({ type: 'TRANSFER', app_user_id: undefined, transferred_from: [USER], transferred_to: [other] })
    expect(mockDb.upsertPremiumEntitlement.mock.calls.map(([row]) => row.user_id).sort()).toEqual([USER, other].sort())
  })
})

describe('refresh after a purchase', () => {
  it('refreshes only the signed-in account', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(subscriber('2027-01-12T10:00:00Z')), { status: 200 }))
    const token = jwt.sign({ userId: USER }, process.env.JWT_SECRET!)
    const res = await request(app).post('/api/premium/refresh').set('Authorization', `Bearer ${token}`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ active: true, expiresAt: '2027-01-12T10:00:00.000Z' })
  })
})
