/**
 * Premium, bought in the App Store and read from RevenueCat (ADR-0028).
 *
 * RevenueCat is the source of truth. A webhook only says "something changed for
 * these people"; we then read their current entitlement from RevenueCat and
 * store that. Replays, duplicates and out-of-order deliveries therefore cannot
 * leave the wrong answer behind.
 *
 * The RevenueCat App User ID is the HealthyFlow user-row id (ADR-0015). Any
 * other id, such as an anonymous `$RCAnonymousID:`, has no account to update.
 */
import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { db } from './supabase-client'

export const PREMIUM_ENTITLEMENT_ID = 'pro'

const UUID = z.string().uuid()

const SubscriberSchema = z.object({
  subscriber: z.object({
    entitlements: z.record(z.string(), z.object({
      expires_date: z.string().nullable(),
      product_identifier: z.string().optional(),
    }).passthrough()),
  }).passthrough(),
}).passthrough()

export const RevenueCatWebhookSchema = z.object({
  event: z.object({
    id: z.string().min(1),
    type: z.string().min(1),
    app_user_id: z.string().optional(),
    original_app_user_id: z.string().optional(),
    aliases: z.array(z.string()).optional(),
    transferred_from: z.array(z.string()).optional(),
    transferred_to: z.array(z.string()).optional(),
  }).passthrough(),
}).passthrough()

export type PremiumState = { active: boolean; expiresAt: string | null }

export class RevenueCatUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RevenueCatUnavailableError'
  }
}

/** Constant-time check of the Authorization value set in the RevenueCat dashboard. */
export function webhookAuthorized(header: string | undefined): boolean {
  const expected = process.env.REVENUECAT_WEBHOOK_AUTH
  if (!expected || !header) return false
  const a = Buffer.from(header)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Account ids an event concerns. Anything that is not a user-row id is ignored. */
export function affectedUserIds(event: z.infer<typeof RevenueCatWebhookSchema>['event']): string[] {
  const ids = [
    event.app_user_id,
    event.original_app_user_id,
    ...(event.aliases ?? []),
    ...(event.transferred_from ?? []),
    ...(event.transferred_to ?? []),
  ]
  return [...new Set(ids.filter((id): id is string => UUID.safeParse(id).success))]
}

function stateFrom(expiresAt: string | null, now = Date.now()): PremiumState {
  return { active: expiresAt !== null && Date.parse(expiresAt) > now, expiresAt }
}

async function readFromRevenueCat(userId: string) {
  const key = process.env.REVENUECAT_SECRET_KEY
  if (!key) throw new RevenueCatUnavailableError('REVENUECAT_SECRET_KEY is not set')
  let response: Response
  try {
    response = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    })
  } catch (error) {
    throw new RevenueCatUnavailableError(`RevenueCat could not be reached: ${String(error)}`)
  }
  if (!response.ok) throw new RevenueCatUnavailableError(`RevenueCat answered ${response.status}`)
  const parsed = SubscriberSchema.safeParse(await response.json())
  if (!parsed.success) throw new RevenueCatUnavailableError('RevenueCat answered in an unexpected shape')
  const entitlement = parsed.data.subscriber.entitlements[PREMIUM_ENTITLEMENT_ID]
  // A lifetime entitlement has no expiry; Premium is sold only as a subscription,
  // so one is treated as far-future rather than guessed at.
  const expiresAt = entitlement
    ? new Date(entitlement.expires_date ?? '9999-12-31T00:00:00Z').toISOString()
    : null
  return { expiresAt, productId: entitlement?.product_identifier ?? null }
}

export const Premium = {
  /** Throws when the store cannot be read. A failed read is never "not Premium". */
  async read(userId: string): Promise<PremiumState> {
    const row = await db.getPremiumEntitlement(userId)
    return stateFrom(row?.expires_at ?? null)
  },

  /** Re-reads one account from RevenueCat and stores the answer. */
  async refresh(userId: string): Promise<PremiumState> {
    const { expiresAt, productId } = await readFromRevenueCat(userId)
    await db.upsertPremiumEntitlement({ user_id: userId, expires_at: expiresAt, product_id: productId })
    return stateFrom(expiresAt)
  },

  async handleWebhook(body: unknown): Promise<{ status: 'applied' | 'ignored'; userIds: string[] }> {
    const { event } = RevenueCatWebhookSchema.parse(body)
    const userIds = affectedUserIds(event)
    for (const userId of userIds) await this.refresh(userId)
    await db.recordRevenueCatEvent({ event_id: event.id, type: event.type, user_ids: userIds })
    return { status: userIds.length ? 'applied' : 'ignored', userIds }
  },
}
