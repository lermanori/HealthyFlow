import express from 'express'
import { z } from 'zod'
import { authenticateToken, AuthRequest } from '../middleware/auth'
import { Premium, RevenueCatUnavailableError, webhookAuthorized } from '../premium'

export const premiumRoutes = express.Router()

premiumRoutes.post('/revenuecat', async (req, res) => {
  if (!webhookAuthorized(req.get('authorization'))) return res.status(401).json({ error: 'Unauthorized' })
  try {
    return res.json(await Premium.handleWebhook(req.body))
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid RevenueCat event' })
    // 5xx makes RevenueCat retry the delivery later.
    console.error('RevenueCat webhook could not be applied:', error)
    return res.status(503).json({ error: 'Premium could not be updated' })
  }
})

/** Called by the app right after a purchase or restore, so access does not wait for the webhook. */
premiumRoutes.post('/refresh', authenticateToken, async (req: AuthRequest, res) => {
  try {
    return res.json(await Premium.refresh(req.user.userId))
  } catch (error) {
    console.error('Premium refresh failed:', error)
    const unavailable = error instanceof RevenueCatUnavailableError
    return res.status(unavailable ? 503 : 500).json({ error: 'Premium could not be checked', code: 'premium_unavailable' })
  }
})
