import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Sparkles } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useModalFocus } from '../hooks/useModalFocus'
import { analytics } from '../lib/analytics'
import type { PaywallTrigger } from '../lib/analytics/types'
import { buyPlan, loadPlans, purchasesAvailable, restorePurchases, type PremiumPlan } from '../lib/purchases'
import { premiumService } from '../services/api'
import { paywallTerms, type PaywallMoment } from '../utils/paywall'

type Props = {
  trigger: PaywallTrigger
  moment: PaywallMoment | null
  onClose: () => void
}

const PERIOD_LABEL: Record<PremiumPlan['period'], string> = { month: 'month', year: 'year', other: 'period' }

function headline(trigger: PaywallTrigger, moment: PaywallMoment | null) {
  if (trigger === 'exhausted') return 'You’ve used your free ones.'
  if (moment) return `You’ve used ${moment.used} of your ${moment.size} free.`
  return 'HealthyFlow Premium'
}

export default function PaywallSheet({ trigger, moment, onClose }: Props) {
  const queryClient = useQueryClient()
  const panelRef = useRef<HTMLDivElement>(null)
  const buyRef = useRef<HTMLButtonElement>(null)
  const [plans, setPlans] = useState<PremiumPlan[] | null>(null)
  const [busy, setBusy] = useState<'buy' | 'restore' | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useModalFocus({ open: true, onClose: () => { if (!busy) dismiss() }, containerRef: panelRef, initialFocusRef: buyRef, pending: busy !== null })

  useEffect(() => {
    analytics.capture('paywall_viewed', { trigger, used: moment?.used ?? null, size: moment?.size ?? null })
    if (!purchasesAvailable) return
    loadPlans()
      .then(setPlans)
      .catch((error) => {
        console.error('Premium plans could not be loaded:', error)
        analytics.capture('purchase_failed', { trigger, product_id: null, stage: 'offerings' })
        setPlans([])
      })
    // Viewed once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function dismiss() {
    analytics.capture('paywall_dismissed', { trigger })
    onClose()
  }

  async function afterStoreChange() {
    const state = await premiumService.refresh()
    await queryClient.invalidateQueries({ queryKey: ['credits-summary'] })
    return state.active
  }

  async function buy(plan: PremiumPlan) {
    setBusy('buy')
    setMessage(null)
    analytics.capture('purchase_started', { trigger, product_id: plan.productId })
    try {
      const outcome = await buyPlan(plan)
      if (outcome === 'cancelled') {
        analytics.capture('purchase_cancelled', { trigger, product_id: plan.productId })
        return
      }
    } catch (error) {
      console.error('Purchase failed:', error)
      analytics.capture('purchase_failed', { trigger, product_id: plan.productId, stage: 'purchase' })
      setMessage('The purchase didn’t go through. You were not charged by HealthyFlow.')
      return
    } finally {
      setBusy(null)
    }
    try {
      setBusy('buy')
      const active = await afterStoreChange()
      analytics.capture('purchase_completed', { trigger, product_id: plan.productId, premium_active: active })
      if (active) onClose()
      else setMessage('Apple confirmed the purchase, but Premium isn’t active yet. Try Restore in a minute.')
    } catch (error) {
      console.error('Premium could not be confirmed:', error)
      analytics.capture('purchase_failed', { trigger, product_id: plan.productId, stage: 'refresh' })
      setMessage('Apple confirmed the purchase, but HealthyFlow couldn’t confirm it yet. Try Restore in a minute.')
    } finally {
      setBusy(null)
    }
  }

  async function restore() {
    setBusy('restore')
    setMessage(null)
    try {
      await restorePurchases()
      const active = await afterStoreChange()
      analytics.capture('purchase_restored', { premium_active: active })
      if (active) onClose()
      else setMessage('No Premium subscription was found for this Apple ID.')
    } catch (error) {
      console.error('Restore failed:', error)
      setMessage('Purchases couldn’t be restored right now. Please try again.')
    } finally {
      setBusy(null)
    }
  }

  const plan = plans?.find((p) => p.period === 'month') ?? plans?.[0] ?? null

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="paywall-title">
      <button type="button" aria-label="Not now" disabled={busy !== null} onClick={dismiss} className="absolute inset-0 bg-black/65 backdrop-blur-sm" />
      <div ref={panelRef} tabIndex={-1} className="relative z-10 max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-line-strong bg-page p-5 shadow-2xl outline-none sm:rounded-2xl sm:p-6">
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-accent/10 text-accent">
          <Sparkles className="h-6 w-6" aria-hidden="true" />
        </span>
        <h2 id="paywall-title" className="mt-4 text-2xl font-semibold tracking-tight text-ink">{headline(trigger, moment)}</h2>
        <p className="mt-2 text-base leading-6 text-ink-soft">
          With Premium, say everything on your mind and it goes to your calendar. No monthly limit, up to 100 a day.
        </p>

        {!purchasesAvailable ? (
          <p className="mt-5 rounded-xl bg-sunken p-3 text-sm text-ink">Premium is available in the HealthyFlow iPhone app.</p>
        ) : plans === null ? (
          <div className="mt-6 flex justify-center" role="status"><Loader2 className="h-6 w-6 animate-spin text-ink-muted" aria-label="Loading" /></div>
        ) : plan === null ? (
          <p className="mt-5 rounded-xl bg-sunken p-3 text-sm text-ink">Premium couldn’t be loaded from the App Store. Please try again later.</p>
        ) : (
          <>
            {plan.trial && (
              <p className="mt-5 text-base font-medium text-ink">Free for {plan.trial}, then {plan.price} / {PERIOD_LABEL[plan.period]}.</p>
            )}
            <button ref={buyRef} type="button" disabled={busy !== null} onClick={() => void buy(plan)} className={`btn-primary ${plan.trial ? 'mt-3' : 'mt-6'} min-h-14 w-full text-base font-semibold disabled:opacity-60`}>
              {busy === 'buy' ? 'Working…' : `Get Premium · ${plan.price} / ${PERIOD_LABEL[plan.period]}`}
            </button>
            <p className="mt-3 text-xs leading-5 text-ink-muted">
              {paywallTerms({ price: plan.price, period: PERIOD_LABEL[plan.period], trial: plan.trial })}
            </p>
          </>
        )}

        {message && <p role="alert" className="mt-4 rounded-lg border border-state-danger/30 bg-state-danger/10 p-3 text-sm text-state-danger">{message}</p>}

        <div className="mt-4 flex items-center justify-between">
          <button type="button" disabled={busy !== null} onClick={dismiss} className="min-h-11 px-1 text-sm font-medium text-ink-muted">Not now</button>
          {purchasesAvailable && (
            <button type="button" disabled={busy !== null} onClick={() => void restore()} className="min-h-11 px-1 text-sm font-medium text-accent">
              {busy === 'restore' ? 'Restoring…' : 'Restore purchases'}
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-ink-muted">
          <Link to="/terms" className="underline underline-offset-2">Terms of Use</Link>{' · '}
          <Link to="/privacy" className="underline underline-offset-2">Privacy Policy</Link>
        </p>
      </div>
    </div>,
    document.body,
  )
}
