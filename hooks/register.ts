import { atom, read, update } from 'claude-code'
import type { CommandRunResult, EngineInterface, PluginOptions, Register, Timer } from 'claude-code'

import type { NexosCost, NexosRoute, NexosTopModel, NexosUsageMetrics } from '../types'

const COMMAND = 'nexos-cost'
const FIRST_REFRESH_DELAY_MS = 1_000
const SETTLE_DELAY_MS = 15_000
const REQUEST_TIMEOUT_MS = 15_000
const MAX_RANGE_DAYS = 89
const ERROR_TEXT_LIMIT = 200
const MODEL_NAME_LIMIT = 40
const MIN_CLAUDE_CODE = [2, 1, 326] as const
const OUTDATED_TEXT = `nexos-cost: the report needs Claude Code ${MIN_CLAUDE_CODE.join('.')} or later. Run \`claude update\`, then try again.`
const TRUSTED_DOMAIN = 'nexos.ai'
const MESSAGES_PATH = /\/v1\/messages(?:[/?]|$)/
const DAY_MS = 24 * 60 * 60 * 1000

const report = atom({ plugin: 'nexos-cost', key: 'report' } as const, null, { shape: 'report-2' })
const route = atom({ plugin: 'nexos-cost', key: 'route' } as const, null, { shape: 'route-2' })

type Settings = {
  apiUrl: string | null
  apiUrlError: string | null
  apiKey: string
  replaceUsage: boolean
}

type Target = {
  baseUrl: string
  sessionId: string
  key: string
}

type Resolution = { target: Target } | { reason: string }

export function normalizeBaseUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    return null
  }

  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export function isTrustedHost(baseUrl: string): boolean {
  const host = new URL(baseUrl).hostname.toLowerCase()

  return host === TRUSTED_DOMAIN || host.endsWith(`.${TRUSTED_DOMAIN}`)
}

export function baseUrlOfMessagesRequest(requestUrl: string): string | null {
  const match = MESSAGES_PATH.exec(requestUrl)
  if (!match) {
    return null
  }

  return normalizeBaseUrl(requestUrl.slice(0, match.index))
}

export function sessionOf(seen: NexosRoute | null, localId: string): string {
  return seen?.localId === localId && seen.sessionId ? seen.sessionId : localId
}

function settingsOf(options: PluginOptions): Settings {
  const rawUrl = String(options.api_url ?? '').trim()
  const apiUrl = rawUrl ? normalizeBaseUrl(rawUrl) : null

  return {
    apiUrl,
    apiUrlError: rawUrl && !apiUrl ? 'The api_url option must be an https URL without credentials, query or fragment.' : null,
    apiKey: String(options.api_key ?? '').trim(),
    replaceUsage: options.replace_usage === true,
  }
}

function asCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

export function metricsOf(raw: unknown): NexosUsageMetrics {
  const value = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}

  return {
    requests: asCount(value.requests),
    tokens_input: asCount(value.tokens_input),
    tokens_output: asCount(value.tokens_output),
    tokens_cache_write: asCount(value.tokens_cache_write),
    tokens_cache_read: asCount(value.tokens_cache_read),
    tokens_reasoning: asCount(value.tokens_reasoning),
    tokens_total: asCount(value.tokens_total),
    cost_total: asCount(value.cost_total),
  }
}

function topModelsOf(raw: unknown): NexosTopModel[] {
  if (!Array.isArray(raw)) {
    return []
  }

  return raw
    .filter(row => row !== null && typeof row === 'object')
    .map(row => ({ ...metricsOf(row), model: modelName((row as { model?: unknown }).model) }))
}

function printable(text: string, limit: number): string {
  const clean = text.replace(/[^\x20-\x7e]+/g, ' ').trim()

  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean
}

export function modelName(raw: unknown): string {
  const clean = String(raw ?? '')
    .replace(/[^A-Za-z0-9._ -]+/g, '_')
    .replace(/ {2,}/g, ' ')
    .trim()
  if (!clean) {
    return '?'
  }

  return clean.length > MODEL_NAME_LIMIT ? `${clean.slice(0, MODEL_NAME_LIMIT)}...` : clean
}

export function isSupportedVersion(version: string | undefined): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')
  if (!match) {
    return false
  }

  const parts = match.slice(1).map(Number)
  for (const [i, min] of MIN_CLAUDE_CODE.entries()) {
    const part = parts[i] ?? 0
    if (part !== min) {
      return part > min
    }
  }

  return true
}

async function runsSupportedVersion($: EngineInterface): Promise<boolean> {
  try {
    const { version, base } = await $.session.version()

    return isSupportedVersion(base ?? version)
  } catch {
    return false
  }
}

export function money(metrics: NexosUsageMetrics): string {
  if (metrics.cost_total < 0.005 && metrics.tokens_total > 0) {
    return '<$0.01'
  }

  return `$${metrics.cost_total.toFixed(2)}`
}

function compact(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1)}M`
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1)}k`
  }

  return String(n)
}

export function statusLine(current: NexosCost | null): string | undefined {
  if (!current) {
    return undefined
  }
  if (!current.totals) {
    return current.error ? 'nexos: cost unavailable' : undefined
  }

  const figure = `nexos ${money(current.totals)} · ${current.totals.requests} req`

  return current.error ? `${figure} (stale)` : figure
}

function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function fromDate(startDate: string | undefined, now: number): string {
  const earliest = utcDate(now - MAX_RANGE_DAYS * DAY_MS)
  if (!startDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    return earliest
  }

  const today = utcDate(now)
  if (startDate > today) {
    return today
  }

  return startDate < earliest ? earliest : startDate
}

async function envValue(get: () => Promise<string | undefined>): Promise<string> {
  try {
    return (await get())?.trim() ?? ''
  } catch {
    return ''
  }
}

async function sessionStartDate($: EngineInterface): Promise<string | undefined> {
  try {
    const { startedAt } = await $.session.usage()

    return Number.isFinite(startedAt) && startedAt > 0 ? utcDate(startedAt) : undefined
  } catch {
    return undefined
  }
}

async function resolve($: EngineInterface, settings: Settings): Promise<Resolution> {
  if (settings.apiUrlError) {
    return { reason: settings.apiUrlError }
  }

  const localId = await $.session.id()
  const seen = await read($, route)
  const sessionId = sessionOf(seen, localId)

  let baseUrl = settings.apiUrl
  if (!baseUrl) {
    const envBase = normalizeBaseUrl(await envValue(() => $.env.get('ANTHROPIC_BASE_URL')))
    const candidate = seen?.baseUrl ?? envBase
    if (!candidate || !isTrustedHost(candidate)) {
      return {
        reason: `Claude Code is not talking to a ${TRUSTED_DOMAIN} host. Point ANTHROPIC_BASE_URL at nexos, or set the api_url option.`,
      }
    }
    baseUrl = candidate
  }

  const key =
    settings.apiKey ||
    (await envValue(() => $.env.get('ANTHROPIC_AUTH_TOKEN'))) ||
    (await envValue(() => $.env.get('ANTHROPIC_API_KEY')))
  if (!key) {
    return { reason: 'No nexos API key found. Set ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY or the api_key option.' }
  }

  return { target: { baseUrl, sessionId, key } }
}

function failureText(status: number, body: string): string {
  if (status === 401 || status === 403) {
    return `HTTP ${status}: this API key cannot read /v1/usage for the session`
  }
  if (status === 404) {
    return 'HTTP 404: this nexos API has no /v1/usage session report'
  }
  if (status === 429) {
    return 'HTTP 429: rate limited, will retry after the next turn'
  }

  return `HTTP ${status}: ${printable(body, ERROR_TEXT_LIMIT)}`
}

async function fetchReport($: EngineInterface, target: Target): Promise<NexosCost> {
  const now = Date.now()
  const query = new URLSearchParams({
    session_id: target.sessionId,
    granularity: 'total',
    include: 'top_models',
    top_models_limit: '10',
    from: fromDate(await sessionStartDate($), now),
    to: utcDate(now),
  })
  const previous = await read($, report)
  const kept = previous?.sessionId === target.sessionId ? previous : null
  const failed = (error: string): NexosCost => ({
    sessionId: target.sessionId,
    totals: kept?.totals ?? null,
    topModels: kept?.topModels ?? [],
    fetchedAt: kept?.fetchedAt ?? null,
    error,
  })

  try {
    const response = await $.http.fetch(`${target.baseUrl}/v1/usage?${query}`, {
      headers: { Authorization: `Bearer ${target.key}`, Accept: 'application/json' },
      timeoutMs: REQUEST_TIMEOUT_MS,
      redirect: 'manual',
    })
    if (!response.ok) {
      return failed(failureText(response.status, response.text))
    }

    const body: unknown = JSON.parse(response.text)
    if (body === null || typeof body !== 'object' || !('totals' in body)) {
      return failed('the usage report had no totals')
    }
    const shaped = body as { totals: unknown; top_models?: unknown }

    return {
      sessionId: target.sessionId,
      totals: metricsOf(shaped.totals),
      topModels: topModelsOf(shaped.top_models),
      fetchedAt: now,
      error: null,
    }
  } catch (err) {
    return failed(err instanceof SyntaxError ? 'the usage report was not JSON' : printable(String(err instanceof Error ? err.message : err), ERROR_TEXT_LIMIT))
  }
}

export function describe(current: NexosCost | null, resolution: Resolution): string {
  if ('reason' in resolution) {
    return `nexos-cost: ${resolution.reason}`
  }

  const { target } = resolution
  const lines = [`nexos usage for session ${target.sessionId}`, `API: ${target.baseUrl}`]
  if (current?.totals) {
    const t = current.totals
    lines.push(
      '',
      `Cost:       ${money(t)}`,
      `Requests:   ${t.requests}`,
      `Tokens:     ${compact(t.tokens_total)} total`,
      `            ${compact(t.tokens_input)} in · ${compact(t.tokens_output)} out · ${compact(t.tokens_reasoning)} reasoning · ${compact(t.tokens_cache_read)} cache read · ${compact(t.tokens_cache_write)} cache write`,
    )
    if (current.topModels.length > 0) {
      lines.push('', 'By model (names set by your company owner):')
      for (const row of current.topModels) {
        lines.push(`  ${money(row).padStart(8)}  ${String(row.requests).padStart(5)} req  "${row.model}"`)
      }
    }
    lines.push(
      '',
      'Includes every request nexos billed for this session: subagents, background calls and auto mode checks. Cost is rounded to cents and can lag the latest request by a few seconds.',
    )
  } else if (!current?.error) {
    lines.push('', 'No usage recorded for this session yet.')
  }
  if (current?.error) {
    lines.push('', `Last refresh failed: ${current.error}`)
  }

  return lines.join('\n')
}

const refreshes: { epoch: number; started: number; written: number; timers: Timer[] } = {
  epoch: 0,
  started: 0,
  written: 0,
  timers: [],
}

async function refresh($: EngineInterface, settings: Settings, epoch = refreshes.epoch): Promise<NexosCost | null> {
  const seq = ++refreshes.started
  const resolution = await resolve($, settings)
  if ('reason' in resolution) {
    if (epoch === refreshes.epoch) {
      $.ui.status(undefined)
    }
    return null
  }

  const next = await fetchReport($, resolution.target)
  if (epoch !== refreshes.epoch || seq < refreshes.written) {
    return null
  }
  refreshes.written = seq
  await update($, report, () => next)
  $.ui.status(statusLine(next))

  return next
}

function cancelTimers(): void {
  for (const timer of refreshes.timers.splice(0)) {
    timer.cancel()
  }
}

function scheduleRefreshes($: EngineInterface, settings: Settings): void {
  cancelTimers()
  const run = () => {
    void refresh($, settings).catch(() => null)
  }
  refreshes.timers.push($.clock.after(FIRST_REFRESH_DELAY_MS, run), $.clock.after(SETTLE_DELAY_MS, run))
}

async function show($: EngineInterface, settings: Settings): Promise<CommandRunResult> {
  const epoch = refreshes.epoch
  if (!(await runsSupportedVersion($))) {
    return { text: OUTDATED_TEXT, isTextDisplayOnly: true }
  }

  const current = await refresh($, settings, epoch)
  const shown = current ?? (await read($, report))

  return { text: describe(shown, await resolve($, settings)), isTextDisplayOnly: true }
}

async function forgetSession($: EngineInterface): Promise<void> {
  refreshes.epoch++
  cancelTimers()
  await update($, route, () => null)
  await update($, report, () => null)
  $.ui.status(undefined)
}

async function rememberRoute($: EngineInterface, settings: Settings, baseUrl: string, sessionId: string): Promise<void> {
  if (baseUrl !== settings.apiUrl && !isTrustedHost(baseUrl)) {
    return
  }
  const localId = await $.session.id()
  const seen = await read($, route)
  if (seen?.baseUrl !== baseUrl || seen.sessionId !== sessionId || seen.localId !== localId) {
    await update($, route, () => ({ baseUrl, sessionId, localId }) satisfies NexosRoute)
  }
}

export const register: Register = (on, options) => {
  const settings = settingsOf(options)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Show what nexos charged for this session',
    })
    const current = await read($, report)
    const sessionId = await $.session.id()
    $.ui.status(current?.sessionId === sessionId ? statusLine(current) : undefined)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      await forgetSession($)
    }

    return next(e)
  })

  on('http.fetch', async ($, e, next) => {
    const response = await next(e)
    if (next.origin.plugin !== 'engine' || !response.value) {
      return response
    }

    const baseUrl = baseUrlOfMessagesRequest(e.url)
    const sessionId = response.value.headers['x-session-id']?.trim()
    if (baseUrl && sessionId && sessionId.length <= 256 && /^[\x21-\x7e]+$/.test(sessionId)) {
      void rememberRoute($, settings, baseUrl, sessionId).catch(() => null)
    }

    return response
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (!e.agentId) {
      scheduleRefreshes($, settings)
    }

    return result
  })

  on('command.run', { command: COMMAND }, async $ => show($, settings)).catch(() => ({
    text: 'nexos-cost: the usage report could not be read right now. Try again in a moment.',
    isTextDisplayOnly: true,
  }))

  if (settings.replaceUsage) {
    on('command.run', { command: 'usage' }, async $ => show($, settings)).catch(($, e, next) => next(e))
  }
}
