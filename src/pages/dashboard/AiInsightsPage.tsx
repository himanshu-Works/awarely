import {
  Sparkles,
  Bot,
  Sun,
  Sunset,
  Moon,
  AlertTriangle,
  RefreshCw,
  Clock,
  Loader2,
  Compass,
} from 'lucide-react'
import { useArea } from '@/contexts/AreaContext'
import { useGeminiSafetySummary } from '@/hooks/useGeminiSafetySummary'
import {
  MIN_REPORTS_FOR_GEMINI,
  ZERO_REPORT_MESSAGE,
  ZERO_REPORT_TITLE,
} from '@/services/gemini.service'
import { SafetyStatusBadge } from '@/components/awareness/SafetyStatusBadge'
import { ConfidenceBadge } from '@/components/design-system/ConfidenceBadge'
import { Card } from '@/components/design-system/Card'
import { Button } from '@/components/design-system/Button'
import { Select } from '@/components/design-system/Select'

export function AiInsightsPage() {
  const { areas, selectedArea, setSelectedArea } = useArea()
  const {
    result: aiResult,
    isGenerating,
    generate,
  } = useGeminiSafetySummary(selectedArea)

  const summaryDoc = aiResult?.summaryDoc ?? null
  const isZeroReports = !selectedArea || selectedArea.reportCount === 0
  const isInsufficientReports =
    Boolean(selectedArea) &&
    selectedArea!.reportCount > 0 &&
    selectedArea!.reportCount < MIN_REPORTS_FOR_GEMINI
  const canGenerateGemini =
    Boolean(selectedArea) && selectedArea!.reportCount >= MIN_REPORTS_FOR_GEMINI

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6 lg:p-8 space-y-8 animate-in fade-in duration-300">
      {/* ── Page Header ─────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3 py-0.5 text-xs font-bold text-indigo-700 dark:text-indigo-300">
            <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
            <span>AI Safety Insights Engine</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--foreground)]">
            Contextual Community Intelligence
          </h1>
          <p className="text-sm text-[var(--foreground-secondary)]">
            Explicit, privacy-safe synthesis of approved anonymized observations.
          </p>
        </div>

        {/* Area Switcher */}
        <div className="w-full sm:w-64">
          <Select
            id="insights-area-select"
            value={selectedArea?.id || ''}
            onChange={(e) => {
              const found = areas.find((a) => a.id === e.target.value)
              if (found) setSelectedArea(found)
            }}
            options={areas.map((a) => ({
              value: a.id,
              label: `${a.name} (${a.city})`,
            }))}
          />
        </div>
      </div>

      {selectedArea ? (
        <div className="space-y-6">
          {/* ── Zero Approved Reports Banner ─────────────────────────── */}
          {isZeroReports ? (
            <div className="rounded-3xl border border-[var(--border)] bg-[var(--surface-muted)] p-8 text-center space-y-3 shadow-xl">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-1 text-xs font-semibold text-[var(--foreground-secondary)]">
                <Compass className="h-3.5 w-3.5 text-[var(--foreground-muted)]" />
                <span>{ZERO_REPORT_TITLE}</span>
              </div>
              <h2 className="text-lg font-bold text-[var(--foreground)]">
                {ZERO_REPORT_MESSAGE}
              </h2>
              <p className="text-xs text-[var(--foreground-muted)] max-w-lg mx-auto leading-relaxed">
                Awarely never calls Gemini or fabricates safety scores when no approved community reports exist for an area.
              </p>
            </div>
          ) : (
            <>
              {/* ── Spotlight Synthesis Card ───────────────────────────────── */}
              <div className="rounded-3xl border border-indigo-500/30 bg-[var(--surface)] p-6 sm:p-8 shadow-2xl space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-indigo-500/20 pb-4">
                  <div>
                    <span className="text-xs text-indigo-600 dark:text-indigo-400 font-semibold">
                      Community Safety Context For
                    </span>
                    <h2 className="text-xl sm:text-2xl font-bold text-[var(--foreground)]">
                      {selectedArea.name} ({selectedArea.city})
                    </h2>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-xs text-[var(--foreground-secondary)] bg-[var(--surface-muted)] px-3 py-1.5 rounded-xl border border-[var(--border)] flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-teal-500" />
                      <span>{summaryDoc?.freshnessText || 'Evaluating freshness...'}</span>
                    </span>

                    {canGenerateGemini && (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={isGenerating}
                        onClick={() => generate(aiResult?.source === 'gemini')}
                        leftIcon={
                          isGenerating ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : aiResult?.source === 'unavailable' ? (
                            <RefreshCw className="h-3.5 w-3.5" />
                          ) : (
                            <Sparkles className="h-3.5 w-3.5" />
                          )
                        }
                      >
                        {isGenerating
                          ? 'Generating...'
                          : aiResult?.source === 'unavailable'
                          ? 'Retry AI Summary'
                          : 'Generate AI Safety Summary'}
                      </Button>
                    )}
                  </div>
                </div>

                {/* Badges Bar */}
                <div className="flex flex-wrap items-center gap-3">
                  <SafetyStatusBadge area={selectedArea} showDescription />
                  <ConfidenceBadge
                    tier={selectedArea.confidenceLevel || 'low'}
                    reportCount={selectedArea.reportCount}
                    showDetail
                  />
                  <span className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-500/10 px-2.5 py-1 rounded-lg border border-indigo-500/30">
                    {aiResult?.sourceLabel || 'Community data summary'}
                  </span>
                  {aiResult?.cached && (
                    <span className="text-[11px] text-[var(--foreground-muted)] bg-[var(--surface-muted)] px-2.5 py-1 rounded-lg border border-[var(--border)]">
                      Cached
                    </span>
                  )}
                </div>

                {isInsufficientReports && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                    Limited community data ({selectedArea.reportCount}/{MIN_REPORTS_FOR_GEMINI} approved reports needed for Gemini synthesis). Showing factual community summary instead.
                  </div>
                )}

                {/* Core AI Narrative */}
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)] p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-indigo-700 dark:text-indigo-300">
                      <Bot className="h-4 w-4 text-indigo-500" />
                      <span>{aiResult?.sourceLabel || 'Community data summary'}</span>
                    </div>
                    <span className="text-[11px] text-[var(--foreground-muted)]">
                      {selectedArea.reportCount} approved report{selectedArea.reportCount === 1 ? '' : 's'}
                      {summaryDoc?.modelVersion && aiResult?.source === 'gemini'
                        ? ` • ${summaryDoc.modelVersion}`
                        : ''}
                    </span>
                  </div>
                  <p className="text-sm sm:text-base text-[var(--foreground)] leading-relaxed font-normal">
                    {summaryDoc?.summaryText}
                  </p>
                </div>

                {/* ── Separate Time-of-Day Context Breakdowns (Day, Evening, Night) ── */}
                <div className="space-y-2 pt-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--foreground-muted)]">
                    Time-of-Day Environmental Insights
                  </h3>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {/* Day Breakdown */}
                    <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-amber-700 dark:text-amber-300">
                          <Sun className="h-4 w-4 text-amber-500" />
                          <span>Daylight (06:00 – 17:00)</span>
                        </div>
                        <span className="text-xs font-bold text-amber-700 dark:text-amber-300">
                          {summaryDoc?.day.comfortScore ?? selectedArea.timeScores?.day ?? 0}/100
                        </span>
                      </div>
                      <p className="text-xs text-[var(--foreground-secondary)] leading-relaxed">
                        {summaryDoc?.day.summaryText}
                      </p>
                      {summaryDoc?.day.topObservations && summaryDoc.day.topObservations.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {summaryDoc.day.topObservations.map((obs) => (
                            <span
                              key={obs}
                              className="text-[10px] bg-amber-500/15 text-amber-800 dark:text-amber-300 px-2 py-0.5 rounded-md border border-amber-500/30"
                            >
                              {obs}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Evening Breakdown */}
                    <div className="rounded-2xl border border-orange-500/30 bg-orange-500/10 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-orange-700 dark:text-orange-300">
                          <Sunset className="h-4 w-4 text-orange-500" />
                          <span>Evening (17:00 – 21:00)</span>
                        </div>
                        <span className="text-xs font-bold text-orange-700 dark:text-orange-300">
                          {summaryDoc?.evening.comfortScore ?? selectedArea.timeScores?.evening ?? 0}/100
                        </span>
                      </div>
                      <p className="text-xs text-[var(--foreground-secondary)] leading-relaxed">
                        {summaryDoc?.evening.summaryText}
                      </p>
                      {summaryDoc?.evening.topObservations && summaryDoc.evening.topObservations.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {summaryDoc.evening.topObservations.map((obs) => (
                            <span
                              key={obs}
                              className="text-[10px] bg-orange-500/15 text-orange-800 dark:text-orange-300 px-2 py-0.5 rounded-md border border-orange-500/30"
                            >
                              {obs}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Night Breakdown */}
                    <div className="rounded-2xl border border-indigo-500/30 bg-indigo-500/10 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300">
                          <Moon className="h-4 w-4 text-indigo-500" />
                          <span>Night (21:00 – 06:00)</span>
                        </div>
                        <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300">
                          {summaryDoc?.night.comfortScore ?? selectedArea.timeScores?.night ?? 0}/100
                        </span>
                      </div>
                      <p className="text-xs text-[var(--foreground-secondary)] leading-relaxed">
                        {summaryDoc?.night.summaryText}
                      </p>
                      {summaryDoc?.night.topObservations && summaryDoc.night.topObservations.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {summaryDoc.night.topObservations.map((obs) => (
                            <span
                              key={obs}
                              className="text-[10px] bg-indigo-500/15 text-indigo-800 dark:text-indigo-300 px-2 py-0.5 rounded-md border border-indigo-500/30"
                            >
                              {obs}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* ── Key Community Takeaways ─────────────────────────────────── */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Card variant="navy" className="p-5 space-y-2 border-[var(--border)]">
                  <span className="text-xs text-[var(--foreground-muted)] uppercase font-semibold">
                    Illumination Condition
                  </span>
                  <p className="text-sm font-bold text-[var(--foreground)]">
                    {selectedArea.topObservations?.includes('Poor lighting')
                      ? 'Variable / Dim Off Arterials'
                      : 'No Poor-Lighting Pattern Flagged'}
                  </p>
                  <p className="text-[11px] text-[var(--foreground-muted)]">
                    Based on aggregated observation tags.
                  </p>
                </Card>

                <Card variant="navy" className="p-5 space-y-2 border-[var(--border)]">
                  <span className="text-xs text-[var(--foreground-muted)] uppercase font-semibold">
                    Community Volume
                  </span>
                  <p className="text-sm font-bold text-[var(--foreground)]">
                    {selectedArea.reportCount >= 20
                      ? 'Higher Volume'
                      : selectedArea.reportCount >= MIN_REPORTS_FOR_GEMINI
                      ? 'Moderate Volume'
                      : 'Limited Volume'}
                  </p>
                  <p className="text-[11px] text-[var(--foreground-muted)]">
                    {selectedArea.reportCount} approved observations logged.
                  </p>
                </Card>

                <Card variant="navy" className="p-5 space-y-2 border-[var(--border)]">
                  <span className="text-xs text-[var(--foreground-muted)] uppercase font-semibold">
                    Assistance Signals
                  </span>
                  <p className="text-sm font-bold text-[var(--foreground)]">
                    {selectedArea.topObservations?.includes('Police presence')
                      ? 'Police Presence Reported'
                      : 'No Specific Patrol Reports'}
                  </p>
                  <p className="text-[11px] text-[var(--foreground-muted)]">
                    Derived from approved community tags only.
                  </p>
                </Card>
              </div>
            </>
          )}

          {/* ── Non-Judgmental Disclaimer Notice ────────────────────────── */}
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-200/90 leading-relaxed flex items-start gap-3">
            <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <strong className="font-semibold text-amber-800 dark:text-amber-200">
                Ethical AI Transparency & Guardrails:{' '}
              </strong>
              <p className="text-[var(--foreground-secondary)]">
                Awarely summarizes anonymized, aggregated community observations into neutral awareness notes. It never predicts crimes, guarantees personal safety, recommends routes, or replaces emergency services.
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="p-8 text-center text-[var(--foreground-muted)]">
          Please select an area to view AI insights.
        </div>
      )}
    </div>
  )
}
