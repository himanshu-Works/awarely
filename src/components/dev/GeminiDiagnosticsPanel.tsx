/**
 * Development-Only "Gemini AI Diagnostics" Panel (inside authorized DevToolsPage)
 *
 * Security invariants:
 * - Lazy-loaded strictly behind `import.meta.env.DEV` in DevToolsPage.tsx so
 *   Vite/Rollup excludes this component completely from production bundles.
 * - Renders ONLY on `localhost` or `127.0.0.1` in development builds.
 * - Uses ONLY isolated synthetic demonstration aggregates (never touches real
 *   area scores, publicReports, or production Firestore).
 * - Never displays prompts, credentials, debug tokens, or full raw API responses.
 */

import { useRef, useState } from 'react'
import {
  Sparkles,
  Loader2,
  Trash2,
  FlaskConical,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react'
import {
  DEVTOOLS_SYNTHETIC_AGGREGATE,
  GEMINI_MODEL_ID,
  GEMINI_PROVIDER_LABEL,
  geminiService,
  isGeminiSdkInitialized,
  type GeminiSafetySummaryResult,
  type PrivacySafeAggregateInput,
} from '@/services/gemini.service'
import { getAppCheckInstance } from '@/firebase/app-check'
import { Card } from '@/components/design-system/Card'
import { Button } from '@/components/design-system/Button'
import { Badge } from '@/components/design-system/Badge'

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1'])

const INSUFFICIENT_SYNTHETIC_AGGREGATE: PrivacySafeAggregateInput = {
  totalApprovedReports: 3,
  ratingDistribution: { '1': 0, '2': 1, '3': 1, '4': 1, '5': 0 },
  timePeriodCounts: { day: 2, evening: 1, night: 0 },
  observationTagCounts: { 'Well-lit': 2 },
  calculatedSafetyScore: 50,
  confidenceCategory: 'low',
  relativeFreshness: 'last_24_hours',
  timePeriodPatterns: {
    day: { reportCount: 2, averageRating: 3.5 },
    evening: { reportCount: 1, averageRating: 2.0 },
    night: { reportCount: 0, averageRating: null },
  },
}

function isLocalhostDev(): boolean {
  if (!import.meta.env.DEV) return false
  if (typeof window === 'undefined') return false
  return LOCALHOST_HOSTNAMES.has(window.location.hostname)
}

export function GeminiDiagnosticsPanel() {
  const inFlightRef = useRef(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [lastResult, setLastResult] = useState<GeminiSafetySummaryResult | null>(null)
  const [lastActionLabel, setLastActionLabel] = useState<string>('Not run yet')
  const [cacheCount, setCacheCount] = useState<number>(() => geminiService.getCacheSize())
  const [cacheNotice, setCacheNotice] = useState<string | null>(null)

  if (!isLocalhostDev()) {
    return null
  }

  const appCheckAvailable = getAppCheckInstance() !== null
  const sdkInitialized = isGeminiSdkInitialized()

  async function runDiagnostic(
    actionKey: string,
    label: string,
    scopeId: string,
    aggregate: PrivacySafeAggregateInput | null,
    forceRefresh: boolean,
  ) {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setBusyAction(actionKey)
    setCacheNotice(null)

    try {
      const res = await geminiService.generateFromAggregate(scopeId, aggregate, {
        forceRefresh,
        isDemonstrationData: true,
      })
      setLastResult(res)
      setLastActionLabel(label)
      setCacheCount(geminiService.getCacheSize())
    } finally {
      inFlightRef.current = false
      setBusyAction(null)
    }
  }

  function handleClearCache() {
    geminiService.clearCache()
    setCacheCount(geminiService.getCacheSize())
    setCacheNotice('In-memory AI summary cache cleared.')
  }

  const generationStatus = busyAction
    ? 'RUNNING'
    : !lastResult
    ? 'IDLE'
    : lastResult.source === 'gemini'
    ? 'SUCCESS'
    : lastResult.errorCategory === 'insufficient_data'
    ? 'GATED (NO GEMINI CALL)'
    : 'FALLBACK'

  return (
    <Card variant="navy" className="p-6 space-y-5 border-indigo-500/30 shadow-xl">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-[var(--border)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-300 font-bold text-base">
            <Sparkles className="h-5 w-5 text-indigo-500" />
            <span>Gemini AI Diagnostics</span>
            <Badge variant="default">DEV ONLY</Badge>
          </div>
          <p className="text-xs text-[var(--foreground-muted)]">
            Isolated live testing using synthetic aggregate statistics only. Never writes to Firestore or real area scores.
          </p>
        </div>

        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] font-bold text-amber-700 dark:text-amber-300 shrink-0 flex items-center gap-1.5">
          <FlaskConical className="h-3.5 w-3.5" />
          <span>Demonstration data — not real community reports.</span>
        </div>
      </div>

      {/* Diagnostic Telemetry Grid (Zero prompts, zero tokens, zero raw API payloads) */}
      <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">Firebase AI SDK</dt>
          <dd className="mt-1 font-bold text-[var(--foreground)]">
            {sdkInitialized ? 'INITIALIZED' : 'LAZY (STANDBY)'}
          </dd>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">App Check</dt>
          <dd className="mt-1 font-bold text-[var(--foreground)]">
            {appCheckAvailable ? 'AVAILABLE' : 'UNAVAILABLE'}
          </dd>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">Selected Model ID</dt>
          <dd className="mt-1 font-mono font-bold text-[var(--foreground)] break-all">
            {GEMINI_MODEL_ID}
          </dd>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">AI Provider</dt>
          <dd className="mt-1 font-semibold text-[var(--foreground)]">
            {GEMINI_PROVIDER_LABEL}
          </dd>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">Generation Status</dt>
          <dd className="mt-1 font-bold text-[var(--foreground)]">{generationStatus}</dd>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">Response Time</dt>
          <dd className="mt-1 font-mono font-semibold text-[var(--foreground)]">
            {lastResult?.responseTimeMs !== null && lastResult?.responseTimeMs !== undefined
              ? `${lastResult.responseTimeMs} ms`
              : '—'}
          </dd>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">Summary Source</dt>
          <dd className="mt-1 font-semibold text-[var(--foreground)]">
            {lastResult ? lastResult.sourceLabel : '—'}
          </dd>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">Cache Status</dt>
          <dd className="mt-1 font-semibold text-[var(--foreground)]">
            {lastResult ? (lastResult.cached ? 'HIT' : 'MISS') : '—'} ({cacheCount} entries)
          </dd>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">Guardrail Validation</dt>
          <dd className="mt-1 font-bold text-[var(--foreground)]">
            {lastResult ? lastResult.guardrailStatus.toUpperCase() : 'NOT RUN'}
          </dd>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
          <dt className="text-[var(--foreground-muted)]">Sanitized Error Category</dt>
          <dd className="mt-1 font-mono text-[11px] font-semibold text-[var(--foreground)]">
            {lastResult?.errorCategory ?? '—'}
          </dd>
        </div>
      </dl>

      {/* Action Buttons */}
      <div className="flex flex-wrap gap-2.5">
        <Button
          variant="primary"
          size="sm"
          disabled={Boolean(busyAction)}
          onClick={() =>
            runDiagnostic(
              'connect',
              'Test Gemini Connection',
              'devtools-synthetic-connect',
              DEVTOOLS_SYNTHETIC_AGGREGATE,
              true,
            )
          }
          leftIcon={
            busyAction === 'connect' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )
          }
        >
          Test Gemini Connection
        </Button>

        <Button
          variant="secondary"
          size="sm"
          disabled={Boolean(busyAction)}
          onClick={() =>
            runDiagnostic(
              'sample',
              'Generate Sample Safety Summary',
              'devtools-synthetic-sample',
              DEVTOOLS_SYNTHETIC_AGGREGATE,
              false,
            )
          }
        >
          Generate Sample Safety Summary
        </Button>

        <Button
          variant="outline"
          size="sm"
          disabled={Boolean(busyAction)}
          onClick={() =>
            runDiagnostic(
              'insufficient',
              'Test Insufficient Data',
              'devtools-synthetic-insufficient',
              INSUFFICIENT_SYNTHETIC_AGGREGATE,
              true,
            )
          }
        >
          Test Insufficient Data
        </Button>

        <Button
          variant="outline"
          size="sm"
          disabled={Boolean(busyAction)}
          onClick={() =>
            runDiagnostic('zero', 'Test Zero Reports', 'devtools-synthetic-zero', null, true)
          }
        >
          Test Zero Reports
        </Button>

        <Button
          variant="outline"
          size="sm"
          disabled={Boolean(busyAction)}
          onClick={handleClearCache}
          leftIcon={<Trash2 className="h-3.5 w-3.5" />}
        >
          Clear AI Cache
        </Button>
      </div>

      {cacheNotice && (
        <div className="rounded-xl border border-teal-500/40 bg-teal-500/10 px-3 py-2 text-xs text-teal-700 dark:text-teal-300">
          {cacheNotice}
        </div>
      )}

      {lastResult && (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)]/50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-bold text-[var(--foreground)]">
              {lastResult.source === 'gemini' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-500" />
              )}
              <span>{lastActionLabel}</span>
            </div>
            <span className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--foreground-secondary)]">
              {lastResult.sourceLabel}
            </span>
          </div>

          <p className="text-xs sm:text-sm text-[var(--foreground)] leading-relaxed">
            {lastResult.summaryDoc.summaryText}
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px] text-[var(--foreground-secondary)]">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <strong className="block text-[var(--foreground)] mb-0.5">Day</strong>
              {lastResult.summaryDoc.day.summaryText}
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <strong className="block text-[var(--foreground)] mb-0.5">Evening</strong>
              {lastResult.summaryDoc.evening.summaryText}
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <strong className="block text-[var(--foreground)] mb-0.5">Night</strong>
              {lastResult.summaryDoc.night.summaryText}
            </div>
          </div>
        </div>
      )}
    </Card>
  )
}
