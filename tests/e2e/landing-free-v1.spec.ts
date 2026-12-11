import { expect, test } from '@playwright/test'

test.describe('landing and sign-up', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  for (const viewport of [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'mobile', width: 360, height: 740 },
  ] as const) {
    test(`leads from the ad to a saved sign-up at ${viewport.name} size`, async ({ page }) => {
      const pageErrors: string[] = []
      page.on('pageerror', error => pageErrors.push(error.message))
      await page.setViewportSize(viewport)
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)

      await page.goto('/?utm_source=instagram&utm_campaign=speak&utm_content=meeting')
      await expect(page.getByRole('heading', { name: 'Say it. It’s in your calendar.' })).toBeVisible()
      expect(await fits()).toBe(true)

      await page.getByRole('main').getByRole('link', { name: 'Get early access' }).first().click()
      await expect(page).toHaveURL(/\/signup\?.*utm_content=meeting/)
      expect(await fits()).toBe(true)

      let status = 500
      let body = ''
      await page.route('**/signup.html', async route => {
        if (route.request().method() !== 'POST') return route.fallback()
        body = route.request().postData() ?? ''
        await route.fulfill({ status, body: '' })
      })
      await page.getByLabel('Email').fill('someone@example.com')
      await page.getByRole('button', { name: 'Get early access' }).click()
      await expect(page.getByRole('alert')).toContainText('didn’t save')
      status = 200
      await page.getByRole('button', { name: 'Get early access' }).click()
      await expect(page.getByRole('heading', { name: 'You’re on the list.' })).toBeVisible()
      const sent = new URLSearchParams(body)
      expect(sent.get('form-name')).toBe('early-access')
      expect(sent.get('email')).toBe('someone@example.com')
      expect(sent.get('utm_content')).toBe('meeting')
      expect(pageErrors).toEqual([])
    })
  }
})
