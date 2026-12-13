/**
 * Apple in-app purchase through RevenueCat (ADR-0028).
 *
 * The only file that imports the RevenueCat SDK. The device only buys and
 * restores; whether someone has Premium is always the server's answer, read
 * after every purchase or restore through `premiumService.refresh`.
 */
import { INTRO_ELIGIBILITY_STATUS, Purchases, PURCHASES_ERROR_CODE, type PurchasesPackage } from '@revenuecat/purchases-capacitor'
import { freeTrialLength } from '../utils/paywall'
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
  /** The free trial this buyer gets, e.g. "1 month"; null when Apple would charge at once. */
  trial: string | null
}

function periodOf(pkg: PurchasesPackage): PremiumPlan['period'] {
  if (pkg.packageType === 'MONTHLY') return 'month'
  if (pkg.packageType === 'ANNUAL') return 'year'
  return 'other'
}

/**
 * Which products still offer this Apple ID their free trial. An unknown answer
 * counts as no: RevenueCat's advice is to show the regular price then.
 */
async function trialEligibleIds(packages: PurchasesPackage[]): Promise<Set<string>> {
  const ids = packages.filter((pkg) => pkg.product.introPrice).map((pkg) => pkg.product.identifier)
  if (ids.length === 0) return new Set()
  try {
    const answers = await Purchases.checkTrialOrIntroductoryPriceEligibility({ productIdentifiers: ids })
    return new Set(ids.filter((id) => answers[id]?.status === INTRO_ELIGIBILITY_STATUS.INTRO_ELIGIBILITY_STATUS_ELIGIBLE))
  } catch (error) {
    console.error('Free-trial eligibility could not be read:', error)
    return new Set()
  }
}

/** The plans in RevenueCat's current offering. Throws when they cannot be read. */
export async function loadPlans(): Promise<PremiumPlan[]> {
  if (!purchasesAvailable || connectedUserId === null) return []
  const offerings = await Purchases.getOfferings()
  const packages = offerings.current?.availablePackages ?? []
  const eligible = await trialEligibleIds(packages)
  return packages.map((pkg) => ({
    pkg,
    productId: pkg.product.identifier,
    price: pkg.product.priceString,
    period: periodOf(pkg),
    trial: freeTrialLength(pkg.product.introPrice, eligible.has(pkg.product.identifier)),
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
