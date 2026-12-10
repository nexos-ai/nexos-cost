import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { baseUrlOfMessagesRequest, fromDate, isTrustedHost, money, normalizeBaseUrl } from './register'

const KEY = 'nx-secret-key'

const RUN = {
  command: 'nexos-cost',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 120 },
} as const

const USAGE = {
  granularity: 'total',
  totals: {
    requests: 155,
    tokens_input: 161411,
    tokens_output: 53470,
    tokens_cache_write: 947009,
    tokens_cache_read: 7241386,
    tokens_reasoning: 70316,
    tokens_total: 8473592,
    cost_total: 0.38,
  },
  top_models: [
    { model: 'Claude Haiku 5.5', requests: 132, tokens_total: 7930249, cost_total: 0.35 },
    { model: 'GLM 5.3 Flash', requests: 22, tokens_total: 542139, cost_total: 0.03 },
  ],
}

type Reply = { status: number; text: string }
type Replier = (url: string) => Reply | Promise<Reply>

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

function world(on: On, env: Record<string, string>, reply: Replier = () => ({ status: 200, text: JSON.stringify(USAGE) })) {
  const fetched: { url: string; auth: string | undefined; redirect: string | undefined }[] = []
  const statuses: (string | undefined)[] = []

  mock.env(on, env)
  on('session.usage', () => ({ value: { startedAt: Date.UTC(2026, 11, 7, 14, 48) } as never }))
  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'nexos-cost' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'cc-session-1' }))
  on('http.fetch', async (_, e) => {
    fetched.push({ url: e.url, auth: e.init?.headers?.Authorization, redirect: e.init?.redirect })
    const { status, text } = await reply(e.url)

    return { value: { status, ok: status >= 200 && status < 300, headers: {}, text } }
  })

  return { fetched, statuses }
}

function only<T>(list: T[]): T {
  expect(list.length).toBe(1)
  const [one] = list
  if (one === undefined) {
    throw new Error('expected one request')
  }

  return one
}

const NEXOS = { ANTHROPIC_BASE_URL: 'https://api.nexos.ai/', ANTHROPIC_AUTH_TOKEN: KEY }

describe('reading the report', () => {
  test('reads the session report from the nexos host Claude Code uses', async ($, on) => {
    const { fetched, statuses } = world(on, NEXOS)

    await $.session.start(START)
    const shown = await $.command.run(RUN)

    const call = only(fetched)
    const url = new URL(call.url)
    expect(url.origin + url.pathname).toBe('https://api.nexos.ai/v1/usage')
    expect(url.searchParams.get('session_id')).toBe('cc-session-1')
    expect(url.searchParams.get('granularity')).toBe('total')
    expect(url.searchParams.get('from')).toBe('2026-12-07')
    expect(url.searchParams.get('to')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(call.auth).toBe(`Bearer ${KEY}`)
    expect(call.redirect).toBe('manual')
    expect(shown.text).toContain('Cost:       $0.38')
    expect(shown.text).toContain('Requests:   155')
    expect(shown.text).toContain('Claude Haiku 5.5')
    expect(statuses.at(-1)).toBe('nexos $0.38 · 155 req')
  })

  test('prefers the api_key option over the environment', { options: { api_key: 'from-option' } }, async ($, on) => {
    const { fetched } = world(on, NEXOS)

    await $.session.start(START)
    await $.command.run(RUN)

    expect(only(fetched).auth).toBe('Bearer from-option')
  })

  test('uses an explicit api_url outside nexos.ai', { options: { api_url: 'https://gw.example.com/' } }, async ($, on) => {
    const { fetched } = world(on, { ANTHROPIC_AUTH_TOKEN: KEY })

    await $.session.start(START)
    await $.command.run(RUN)

    expect(only(fetched).url.startsWith('https://gw.example.com/v1/usage?')).toBe(true)
  })

  test('shows zero for a session with no usage yet', async ($, on) => {
    world(on, NEXOS, () => ({ status: 200, text: JSON.stringify({ totals: {} }) }))

    await $.session.start(START)
    const shown = await $.command.run(RUN)

    expect(shown.text).toContain('Cost:       $0.00')
  })
})

describe('where the key may go', () => {
  test('sends nothing when Claude Code talks to a host outside nexos.ai', async ($, on) => {
    const { fetched, statuses } = world(on, { ANTHROPIC_BASE_URL: 'https://api.anthropic.com', ANTHROPIC_API_KEY: KEY })

    await $.session.start(START)
    const shown = await $.command.run(RUN)

    expect(fetched.length).toBe(0)
    expect(shown.text).toContain('not talking to a nexos.ai host')
    expect(statuses.filter(s => s !== undefined)).toEqual([])
  })

  test('sends nothing to a look-alike host', async ($, on) => {
    const { fetched } = world(on, { ANTHROPIC_BASE_URL: 'https://nexos.ai.evil.example', ANTHROPIC_AUTH_TOKEN: KEY })

    await $.session.start(START)
    await $.command.run(RUN)

    expect(fetched.length).toBe(0)
  })

  test('sends nothing over plain http', async ($, on) => {
    const { fetched } = world(on, { ANTHROPIC_BASE_URL: 'http://api.nexos.ai', ANTHROPIC_AUTH_TOKEN: KEY })

    await $.session.start(START)
    await $.command.run(RUN)

    expect(fetched.length).toBe(0)
  })

  test('refuses an api_url that is not https', { options: { api_url: 'http://gw.example.com' } }, async ($, on) => {
    const { fetched } = world(on, NEXOS)

    await $.session.start(START)
    const shown = await $.command.run(RUN)

    expect(fetched.length).toBe(0)
    expect(shown.text).toContain('must be an https URL')
  })

  test('sends nothing without a key', async ($, on) => {
    const { fetched } = world(on, { ANTHROPIC_BASE_URL: 'https://api.nexos.ai' })

    await $.session.start(START)
    const shown = await $.command.run(RUN)

    expect(fetched.length).toBe(0)
    expect(shown.text).toContain('No nexos API key found')
  })
})

describe('failures', () => {
  test('explains a key that cannot read usage, without echoing it', async ($, on) => {
    world(on, NEXOS, () => ({ status: 403, text: `{"error":"forbidden for ${KEY}"}` }))

    await $.session.start(START)
    const shown = await $.command.run(RUN)

    expect(shown.text).toContain('HTTP 403: this API key cannot read /v1/usage')
    expect(shown.text).not.toContain(KEY)
  })

  test('reports a body that is not JSON', async ($, on) => {
    world(on, NEXOS, () => ({ status: 200, text: '<html>gateway error</html>' }))

    await $.session.start(START)
    const shown = await $.command.run(RUN)

    expect(shown.text).toContain('the usage report was not JSON')
  })

  test('keeps the last figure, marked stale, when a refresh fails', async ($, on) => {
    let isDown = false
    const { statuses } = world(on, NEXOS, () =>
      isDown ? { status: 502, text: 'bad gateway' } : { status: 200, text: JSON.stringify(USAGE) },
    )

    await $.session.start(START)
    await $.command.run(RUN)
    isDown = true
    const shown = await $.command.run(RUN)

    expect(statuses.at(-1)).toBe('nexos $0.38 · 155 req (stale)')
    expect(shown.text).toContain('Cost:       $0.38')
    expect(shown.text).toContain('Last refresh failed: HTTP 502: bad gateway')
  })
})

describe('the session lifecycle', () => {
  test('refreshes after a main-loop turn, then again once usage settles', async ($, on) => {
    const clock = mock.clock(on, { now: Date.UTC(2026, 11, 8, 12) })
    const { fetched, statuses } = world(on, NEXOS)
    on('turn.complete', () => ({ text: 'done' }))

    await $.session.start(START)
    await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'hi', durationMs: 10, isAborted: false })
    expect(fetched.length).toBe(0)

    await clock.advance(1_000)
    expect(fetched.length).toBe(1)
    expect(statuses.at(-1)).toBe('nexos $0.38 · 155 req')

    await clock.advance(14_000)
    expect(fetched.length).toBe(2)
  })

  test('a subagent turn does not trigger a refresh', async ($, on) => {
    const clock = mock.clock(on, { now: Date.UTC(2026, 11, 8, 12) })
    const { fetched } = world(on, NEXOS)
    on('turn.complete', () => ({ text: 'done' }))

    await $.session.start(START)
    await $.turn.complete({ turnId: 't1', agentId: 'a1', reason: 'answer', answer: 'hi', durationMs: 10, isAborted: false })
    await clock.advance(20_000)

    expect(fetched.length).toBe(0)
  })

  test('/clear forgets the figure and drops a refresh still in flight', async ($, on) => {
    let release: () => void = () => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const { statuses } = world(on, NEXOS, async () => {
      await held
      return { status: 200, text: JSON.stringify(USAGE) }
    })
    on('session.end', (_, e) => ({ sessionId: e.sessionId }))

    await $.session.start(START)
    const pending = $.command.run(RUN)
    await $.session.end({ reason: 'clear', sessionId: 'cc-session-1', resume: { id: 'cc-session-1' } })
    release()
    await pending

    expect(statuses.at(-1)).toBe(undefined)
  })
})

describe('helpers', () => {
  test('normalizeBaseUrl keeps https origins and paths, refuses the rest', () => {
    expect(normalizeBaseUrl('https://api.nexos.ai/')).toBe('https://api.nexos.ai')
    expect(normalizeBaseUrl(' https://api.nexos.ai/proxy/ ')).toBe('https://api.nexos.ai/proxy')
    expect(normalizeBaseUrl('http://api.nexos.ai')).toBe(null)
    expect(normalizeBaseUrl('https://user:pw@api.nexos.ai')).toBe(null)
    expect(normalizeBaseUrl('https://api.nexos.ai/?x=1')).toBe(null)
    expect(normalizeBaseUrl('not a url')).toBe(null)
  })

  test('isTrustedHost accepts nexos.ai and its subdomains only', () => {
    expect(isTrustedHost('https://nexos.ai')).toBe(true)
    expect(isTrustedHost('https://api.nexos.ai')).toBe(true)
    expect(isTrustedHost('https://API.NEXOS.AI')).toBe(true)
    expect(isTrustedHost('https://nexos.ai.evil.example')).toBe(false)
    expect(isTrustedHost('https://evilnexos.ai')).toBe(false)
  })

  test('baseUrlOfMessagesRequest finds the base of a messages call', () => {
    expect(baseUrlOfMessagesRequest('https://api.nexos.ai/v1/messages?beta=true')).toBe('https://api.nexos.ai')
    expect(baseUrlOfMessagesRequest('https://api.nexos.ai/v1/messages/count_tokens')).toBe('https://api.nexos.ai')
    expect(baseUrlOfMessagesRequest('https://api.nexos.ai/v1/models')).toBe(null)
    expect(baseUrlOfMessagesRequest('https://api.nexos.ai/v1/messagesx')).toBe(null)
  })

  test('fromDate clamps to the 90-day window', () => {
    const now = Date.UTC(2026, 11, 8, 12)
    expect(fromDate('2026-12-01', now)).toBe('2026-12-01')
    expect(fromDate('2026-01-01', now)).toBe('2026-09-10')
    expect(fromDate('2027-01-01', now)).toBe('2026-12-08')
    expect(fromDate(undefined, now)).toBe('2026-09-10')
    expect(fromDate('garbage', now)).toBe('2026-09-10')
  })

  test('money shows cents and a floor for tiny sessions', () => {
    const zero = { requests: 1, tokens_input: 0, tokens_output: 0, tokens_cache_write: 0, tokens_cache_read: 0, tokens_reasoning: 0, tokens_total: 0, cost_total: 0 }
    expect(money({ ...zero, cost_total: 0.38, tokens_total: 10 })).toBe('$0.38')
    expect(money({ ...zero, tokens_total: 10 })).toBe('<$0.01')
    expect(money(zero)).toBe('$0.00')
  })
})
