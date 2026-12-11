// Opt-in eval: sends dictations through the real capture route and model.
// RUN_CAPTURE_EVAL=1 CAPTURE_CASES=<cases.json> CAPTURE_OUT=<out.json> CAPTURE_MODELS=a,b CAPTURE_RUNS=1
import fs from 'fs'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import { app } from '../../src/index'

jest.mock('../../src/credits', () => ({
  Credits: {
    reserve: jest.fn().mockResolvedValue(true),
    authorizeAction: jest.fn().mockResolvedValue({ ok: true, actionClass: 'text' as const, credits: 1, charged: 1, coveredBy: 'balance' as const }),
    settleAction: jest.fn().mockResolvedValue(undefined),
    refundAction: jest.fn().mockResolvedValue(undefined),
    grant: jest.fn().mockResolvedValue(undefined),
    getBalance: jest.fn(),
  },
  UnpricedModelError: class UnpricedModelError extends Error {},
}))

jest.mock('../../src/supabase-client', () => ({
  db: {
    createAiPendingAction: jest.fn().mockImplementation(async (row) => ({
      id: '11111111-1111-4111-8111-111111111111',
      capability: row.capability,
      args: row.args,
      preview: row.preview,
      expires_at: row.expires_at,
    })),
  },
}))

const live = process.env.RUN_CAPTURE_EVAL === '1' && process.env.OPENAI_API_KEY !== 'test-openai-key'

;(live ? describe : describe.skip)('capture dictation eval', () => {
  jest.setTimeout(590_000)

  it('records the proposals for every dictation', async () => {
    const { now, cases } = JSON.parse(fs.readFileSync(process.env.CAPTURE_CASES!, 'utf8'))
    const RealDate = Date
    const offset = new RealDate(now).getTime() - RealDate.now()
    const realNow = RealDate.now.bind(RealDate)
    class ShiftedDate extends RealDate {
      constructor(...args: any[]) {
        if (args.length === 0) super(realNow() + offset)
        else super(...(args as [any]))
      }
      static now() { return realNow() + offset }
    }
    global.Date = ShiftedDate as DateConstructor

    const out: any[] = []
    try {
      const jobs = (process.env.CAPTURE_MODELS ?? 'gpt-4o-mini').split(',').flatMap((model) =>
        Array.from({ length: Number(process.env.CAPTURE_RUNS ?? 1) }, (_, run) =>
          cases.map((item: any) => ({ model, run, item }))).flat())
      const worker = async () => {
        for (let job = jobs.shift(); job; job = jobs.shift()) {
          const { model, run, item } = job
          const started = performance.now()
          const res = await request(app)
            .post('/api/ai/chat')
            .set('Authorization', `Bearer ${jwt.sign({ userId: `eval-${model}-${run}-${item.id}` }, process.env.JWT_SECRET!)}`)
            .set('x-client-time-zone', item.tz ?? 'Asia/Jerusalem')
            .send({
              model,
              captureTasks: true,
              messages: [{ role: 'user', content: item.text }],
            })
          out.push({
            model, run, id: item.id, status: res.status, ms: Math.round(performance.now() - started),
            error: res.status === 200 ? undefined : res.body,
            reply: res.body.content ?? res.body.message,
            events: (res.body.toolEvents ?? []).map((event: any) => ({ args: event.arguments ?? event.args, result: event.result })),
          })
        }
      }
      await Promise.all(Array.from({ length: 5 }, worker))
    } finally {
      global.Date = RealDate
      fs.writeFileSync(process.env.CAPTURE_OUT!, JSON.stringify(out, null, 1))
    }
    expect(out.every((row) => row.status === 200)).toBe(true)
  })
})
