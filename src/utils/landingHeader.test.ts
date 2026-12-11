import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const landing = readFileSync('public/landing.html', 'utf8')
const signup = readFileSync('public/signup.html', 'utf8')

describe('Landing page', () => {
  it('makes one promise and sends every button to the sign-up page', () => {
    assert.match(landing, /<h1>Say it\. It’s in your calendar\.<\/h1>/)
    const buttons = landing.match(/<a class="btn[^>]*>/g) ?? []
    assert.equal(buttons.length, 3)
    for (const button of buttons) assert.match(button, /data-signup-cta[^>]*href="\/signup"/)
  })

  it('loads no third-party fonts and stores nothing before consent', () => {
    for (const page of [landing, signup]) {
      assert.doesNotMatch(page, /fonts\.(googleapis|gstatic)\.com/)
      assert.match(page, /persistence: 'memory'/)
    }
  })

  it('carries the ad that brought someone into the sign-up form', () => {
    for (const name of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
      assert.match(landing, new RegExp(`'${name}'`))
      assert.match(signup, new RegExp(`name="${name}"`))
    }
  })
})

describe('Sign-up page', () => {
  it('is a Netlify form that only asks for an email', () => {
    assert.match(signup, /name="early-access"[^>]*data-netlify="true"/)
    assert.match(signup, /name="form-name" value="early-access"/)
    const asked = [...signup.matchAll(/<input id="[^"]+"[^>]*name="([^"]+)"/g)].map(([, name]) => name)
    assert.deepEqual(asked, ['email'])
  })
})
