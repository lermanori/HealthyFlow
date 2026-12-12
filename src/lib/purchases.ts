/**
 * Apple in-app purchase through RevenueCat (ADR-0028).
 *
 * The only file that imports the RevenueCat SDK. The device only buys and
 * restores; whether someone has Premium is always the server's answer, read
 * after every purchase or restore through `premiumService.refresh`.
 */
import { Purchases, PURCHASES_ERROR_CODE, type PurchasesPackage } from '@revenuecat/purchases-capacitor'
import { isNativeIOS } from './native'

const IOS_KEY = import.meta.env?.VITE_REVENUECAT_IOS_KEY as string | undefined

/** False on the web, and on iOS builds made without the RevenueCat public key. */
export const purchasesAvailable = isNativeIOS && Boolean(IOS_KEY)

let connectedUserId: string | null = null

/** The RevenueCat App User ID is the HealthyFlow user-row id (ADR-0015). */
export async function connectPurchases(userId: string): Promise<void> {
  if (!purchasesAvailable || connectedUserId === userId) return
  if (connectedUserId === null) {
    await Purchases.configure({ apiKey: IOS_KEY!, appUserID: userId })
  } else {
    await Purchases.logIn({ appUserID: userId })
  }
  connectedUserId = userId
}

export type PremiumPlan = {
  pkg: PurchasesPackage
  productId: string
  /** Apple's localized price, e.g. "€4.99". Never computed here. */
  price: string
  period: 'month' | 'year' | 'other'
}

function periodOf(pkg: PurchasesPackage): PremiumPlan['period'] {
  if (pkg.packageType === 'MONTHLY') return 'month'
  if (pkg.packageType === 'ANNUAL') return 'year'
  return 'other'
}

/** The plans in RevenueCat's current offering. Throws when they cannot be read. */
export async function loadPlans(): Promise<PremiumPlan[]> {
  if (!purchasesAvailable || connectedUserId === null) return []
  const offerings = await Purchases.getOfferings()
  return (offerings.current?.availablePackages ?? []).map((pkg) => ({
    pkg,
    productId: pkg.product.identifier,
    price: pkg.product.priceString,
    period: periodOf(pkg),
  }))
}

export async function buyPlan(plan: PremiumPlan): Promise<'purchased' | 'cancelled'> {
  try {
    await Purchases.purchasePackage({ aPackage: plan.pkg })
    return 'purchased'
  } catch (error) {
    const e = error as { code?: string; userCancelled?: boolean | null }
    if (e.userCancelled || e.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) return 'cancelled'
    throw error
  }
}

export async function restorePurchases(): Promise<void> {
  await Purchases.restorePurchases()
}
