export type NexosUsageMetrics = {
  requests: number
  tokens_input: number
  tokens_output: number
  tokens_cache_write: number
  tokens_cache_read: number
  tokens_reasoning: number
  tokens_total: number
  cost_total: number
}

export type NexosTopModel = NexosUsageMetrics & { model: string }

export type NexosCost = {
  sessionId: string
  totals: NexosUsageMetrics | null
  topModels: NexosTopModel[]
  fetchedAt: number | null
  error: string | null
}

export type NexosRoute = {
  baseUrl: string
  sessionId: string
  localId: string
}

declare module 'claude-code' {
  interface PluginState {
    'nexos-cost': {
      report: Shaped<NexosCost | null>
      route: Shaped<NexosRoute | null>
    }
  }
}
