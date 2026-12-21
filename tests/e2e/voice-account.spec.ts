import { test, expect } from '@playwright/test'

test.use({ viewport: { width: 375, height: 812 }, storageState: { cookies: [], origins: [] } })

const first = 'a-long-address-for-a-small-display@example.org'
const second = 'second@example.org'

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const login = path.endsWith('/auth/login')
    const id = login
      ? request.postDataJSON().email === second ? 'second' : 'first'
      : request.headers().authorization?.split(' ')[1]
    if (!id) return route.fulfill({ status: 401, json: {} })
    const email = id === 'guest' ? null : id === 'demo' ? 'demo-test@example.org' : id === 'second' ? second : first
    const user = { id, email, name: id, role: 'user', authMethod: email ? 'password' : 'guest', emailVerified: !!email }
    if (path.endsWith('/auth/verify')) return route.fulfill({ json: user })
    if (login) return route.fulfill({ json: { user, token: id } })
    if (path.endsWith('/account/export')) return route.fulfill({ json: { account: { email } } })
    return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
  })
})

for (const id of ['first', 'guest', 'demo']) {
  test('voice settings for ' + id, async ({ page }) => {
    await page.goto('/app/capture')
    const signIn = async (email: string) => {
      await page.locator('#email').fill(email)
      await page.locator('#password').fill('test-password')
      await page.locator('button[type=submit]').click()
    }
    if (id === 'first') {
      await signIn(first)
      await page.getByRole('textbox', { name: 'What you need to do' }).fill('Private draft A')
    } else {
      await page.evaluate(token => localStorage.setItem('token', token), id)
      await page.reload()
    }
    const settings = page.getByRole('link', { name: 'Settings', exact: true })
    await settings.click({ timeout: 8000 })
    const account = page.getByRole('region', { name: 'Current account' })
    const logout = account.getByRole('button', { name: 'Sign out' })
    if (id !== 'first') {
      await expect(account).toHaveText(id === 'guest' ? 'Guest' : 'Demo')
      await expect(logout).toHaveCount(0)
      return
    }
    await expect(account).toContainText(first)
    await expect(logout).toBeInViewport()
    await logout.click()
    expect(await page.evaluate(() => localStorage.getItem('healthyflow-session-user-v1'))).toBeNull()
    await expect(page.locator('#email')).toBeVisible()
    await page.reload()
    await expect(page.locator('#email')).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
    await signIn(second)
    await expect(page).toHaveURL(/\/capture$/)
    await expect(page.getByRole('textbox', { name: 'What you need to do' })).toHaveValue('')
    await settings.click({ timeout: 8000 })
    await expect(account).toContainText(second)
    await expect(page.locator('body')).not.toContainText(first)
  })
}
