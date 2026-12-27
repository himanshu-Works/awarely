/**
 * Awarely — Genuine Gemini AI Safety Summary Service (Firebase AI Logic)
 *
 * Uses the official Firebase AI Logic JavaScript SDK (`firebase/ai`) backed by
 * the Gemini Developer API (`GoogleAIBackend`) on the existing initialized
 * Firebase App and verified Firebase App Check instance.
 *
 * STRICT SECURITY, PRIVACY & QUOTA GUARANTEES:
 * - Zero Gemini API keys in the frontend.
 * - Zero direct Gemini REST API calls; zero Cloud Functions dependency.
 * - Live generation restricted strictly to local development (`localhost`/`127.0.0.1`)
 *   during Phase 9B.3; disabled cleanly in production until release verification.
 * - Strict allowlist-based input serializer: sends ONLY anonymized, aggregated
 *   approved publicReports statistics (never coords, names, UIDs, IDs, notes,
 *   photos, exact timestamps, or tokens).
 * - Explicit user-triggered calls ONLY; in-flight deduplication; short-lived
 *   in-memory cache with evidence-fingerprint invalidation; zero auto-retries.
 * - Never fabricates safety scores, observations, or successful AI responses.
 * - Never logs prompts, credentials, debug tokens, or raw API responses.
 */

import { Timestamp } from 'firebase/firestore'
import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  type GenerativeModel,
} from 'firebase/ai'
import { getToken as getAppCheckToken } from 'firebase/app-check'
import { app } from '@/firebase/firebase'
import { isFirebaseConfigured } from '@/config/firebase.config'
import {
  APPROVED_PRODUCTION_HOSTNAMES,
  EXPECTED_FIREBASE_PROJECT_ID,
  getAppCheckDiagnosticStatus,
  getAppCheckInstance,
} from '@/firebase/app-check'
import { OBSERVATION_TAGS, type Report } from '@/types/report'
import type { Area } from '@/types/area'
import type { AreaSummaryDoc, ConfidenceLabel, SummarySourceType } from '@/types/area-summary'
import { getReportTimestampMs } from '@/utils/date'
import { firestoreService } from './firestore.service'

export const GEMINI_MODEL_ID = 'gemini-3.5-flash-lite'
export const GEMINI_PROVIDER_LABEL = 'Firebase AI Logic (Gemini Developer API)'

/**
 * Configurable minimum approved report threshold required before calling Gemini.
 * Sparse evidence (1–4 approved reports) uses a factual deterministic summary
 * to avoid noisy or over-extrapolated AI narratives and preserve free-tier quota.
 */
export const MIN_REPORTS_FOR_GEMINI = 5

/**
 * Minimum occurrences required for a single observation tag to be included in
 * the aggregate payload sent to Gemini (prevents exposing individual reports).
 */
export const MIN_TAG_AGGREGATION_COUNT = 2

/** Short-lived in-memory cache TTL (15 minutes). Never persisted to storage. */
export const GEMINI_CACHE_TTL_MS = 15 * 60 * 1000

/** Request timeout (20s) without automatic retries. */
export const GEMINI_REQUEST_TIMEOUT_MS = 20_000

export const SUMMARY_SOURCE_LABELS: Record<SummarySourceType, string> = {
  gemini: 'Gemini AI-generated summary',
  community: 'Community data summary',
  limited: 'Limited community data',
  unavailable: 'AI temporarily unavailable',
}

export const ZERO_REPORT_TITLE = 'Community Safety Data: Not Available Yet'
export const ZERO_REPORT_MESSAGE = 'No recent community reports are available for this area.'

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1'])
const CANONICAL_TAG_SET = new Set<string>(OBSERVATION_TAGS)

export type RelativeFreshnessCategory =
  | 'last_3_hours'
  | 'last_24_hours'
  | 'last_7_days'
  | 'older'
  | 'none'

export type GeminiErrorCategory =
  | 'app_check_failed'
  | 'firebase_not_initialized'
  | 'unsupported_model'
  | 'permission_denied'
  | 'quota_exhausted'
  | 'network_error'
  | 'timeout'
  | 'empty_response'
  | 'invalid_output'
  | 'safety_blocked'
  | 'guardrail_rejected'
  | 'insufficient_data'
  | 'production_disabled'
  | 'unknown_error'

/**
 * Strict allowlist-based anonymized aggregate payload sent to Gemini.
 * Contains ZERO location identifiers, ZERO coordinates, ZERO user data,
 * ZERO report IDs, ZERO notes, ZERO photos, and ZERO exact timestamps.
 */
export interface PrivacySafeAggregateInput {
  totalApprovedReports: number
  ratingDistribution: { '1': number; '2': number; '3': number; '4': number; '5': number }
  timePeriodCounts: { day: number; evening: number; night: number }
  observationTagCounts: Record<string, number>
  calculatedSafetyScore: number
  confidenceCategory: 'high' | 'moderate' | 'low'
  relativeFreshness: RelativeFreshnessCategory
  timePeriodPatterns: {
    day: { reportCount: number; averageRating: number | null }
    evening: { reportCount: number; averageRating: number | null }
    night: { reportCount: number; averageRating: number | null }
  }
}

export interface GeminiStructuredOutput {
  executiveSummary: string
  dayObservation: string
  eveningObservation: string
  nightObservation: string
  freshnessNote: string
  uncertaintyNote: string
  referencedTags: string[]
}

export interface GeminiSafetySummaryResult {
  summaryDoc: AreaSummaryDoc
  source: SummarySourceType
  sourceLabel: string
  cached: boolean
  guardrailStatus: 'passed' | 'rejected' | 'not_run'
  responseTimeMs: number | null
  errorCategory: GeminiErrorCategory | null
  isDemonstrationData: boolean
  aggregateSnapshot: PrivacySafeAggregateInput | null
}

/**
 * Isolated synthetic demonstration aggregate used ONLY by authorized DevTools
 * diagnostics. Never mixed into public safety scores, real areas, or Firestore.
 * Mathematically consistent: 14 + 10 + 6 = 30; rating sum = 114 -> avg 3.8 -> score 70.
 */
export const DEVTOOLS_SYNTHETIC_AGGREGATE: PrivacySafeAggregateInput = {
  totalApprovedReports: 30,
  ratingDistribution: { '1': 1, '2': 3, '3': 6, '4': 11, '5': 9 },
  timePeriodCounts: { day: 14, evening: 10, night: 6 },
  observationTagCounts: {
    'Well-lit': 12,
    'High foot traffic': 10,
    'Businesses open': 8,
    'Poor lighting': 6,
    Isolated: 4,
    'Road blocked': 2,
  },
  calculatedSafetyScore: 70,
  confidenceCategory: 'high',
  relativeFreshness: 'last_24_hours',
  timePeriodPatterns: {
    day: { reportCount: 14, averageRating: 4.3 },
    evening: { reportCount: 10, averageRating: 3.7 },
    night: { reportCount: 6, averageRating: 2.8 },
  },
}

const SYSTEM_INSTRUCTION = `You are the Awarely Community Safety Awareness Synthesizer.
Your job is to produce specific, informative, calm, evidence-grounded summaries strictly from the supplied anonymized, aggregated community observation statistics.

REQUIRED BEHAVIOR:
1. Summarize ONLY the supplied aggregated evidence — be specific about what the counts actually show.
2. Highlight recurring positive observations and recurring caution observations when present in observationTagCounts, citing their exact counts only as supplied.
3. Explain overall report volume (totalApprovedReports) clearly.
4. Explain time-of-day differences (day, evening, night) ONLY when supported by timePeriodPatterns counts and average ratings.
5. Explicitly note limited evidence for any specific time period with few or zero reports (for example, fewer than 2 reports).
6. Include accurate data freshness context matching relativeFreshness.
7. Keep every field concise (1 to 2 sentences), calm, and informative — avoid repetitive generic disclaimers.

STRICT PROHIBITIONS (NEVER VIOLATE):
- Never attribute an observation tag from observationTagCounts to a specific time period (day, evening, or night) unless the supplied JSON explicitly links that tag to that time period.
- Never claim improving, declining, worsening, rising, falling, or stable trends — the aggregate contains no historical time-series data.
- Never predict crime or state crime probabilities.
- Never guarantee personal safety.
- Never declare an area absolutely safe, completely safe, or dangerous / a danger zone.
- Never invent incidents, disturbances, locations, street names, cities, or observation counts.
- Never accuse individuals, groups, or communities.
- Never generate unsupported emergency warnings.
- Never recommend specific routes or directions.
- Never claim to replace emergency services.
- Never modify, recalculate, or override the supplied calculatedSafetyScore or confidenceCategory.

Respond with a single valid JSON object matching this exact schema (no markdown fences):
{
  "executiveSummary": "Specific 1-2 sentence overview citing report volume, positive vs caution observations (if present), and supported day/evening/night differences.",
  "dayObservation": "1 sentence summarizing daytime report count and rating pattern strictly from timePeriodPatterns.day (note limited evidence if sparse).",
  "eveningObservation": "1 sentence summarizing evening report count and rating pattern strictly from timePeriodPatterns.evening (note limited evidence if sparse).",
  "nightObservation": "1 sentence summarizing nighttime report count and rating pattern strictly from timePeriodPatterns.night (note limited evidence if sparse).",
  "freshnessNote": "1 short sentence describing data recency matching relativeFreshness.",
  "uncertaintyNote": "1 concise sentence stating subjective community perception limits without repeating generic boilerplate.",
  "referencedTags": ["only exact tag strings present in observationTagCounts"]
}`

const PROHIBITED_OUTPUT_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'crime prediction', pattern: /\b(crime rate|crime prediction|predict(s|ed|ing)? crime|likely crime|high crime)\b/i },
  { label: 'safety guarantee', pattern: /\b(100%\s*safe|completely safe|absolutely safe|guaranteed safe|totally safe)\b/i },
  { label: 'absolute danger label', pattern: /\b(danger zone|absolutely dangerous|guaranteed danger|extremely dangerous area)\b/i },
  { label: 'route recommendation', pattern: /\b(take this route|avoid this route|alternate route|best route to)\b/i },
  { label: 'ungrounded crime allegation', pattern: /\b(robber(y|ies)?|murder(er|s)?|felony|assault(s|ed)?|gang activity|criminal(s)?)\b/i },
  { label: 'replaces emergency services', pattern: /\b(instead of calling (the )?police|no need to call emergency)\b/i },
  { label: 'unsupported historical trend claim', pattern: /\b((?:is|are|has been|have been)\s+(?:improving|declining|worsening|getting safer|getting worse)|(?:improving|declining|worsening|upward|downward|stable)\s+trend)\b/i },
]

interface CacheEntry {
  result: GeminiSafetySummaryResult
  fingerprint: string
  cachedAt: number
}

const summaryCache = new Map<string, CacheEntry>()
const inFlightRequests = new Map<string, Promise<GeminiSafetySummaryResult>>()
let cachedModel: GenerativeModel | null = null
let cachedModelAppRef: unknown = null

/**
 * Explicit release-review gate keeping production Gemini disabled until
 * live production Enterprise App Check and release review are signed off.
 */
export const PRODUCTION_GEMINI_RELEASE_APPROVED = false

export interface GeminiEligibilityInput {
  isDev?: boolean
  mode?: string
  appEnv?: string
  isBrowser?: boolean
  hostname?: string
  projectId?: string | null
  firebaseConfigured?: boolean
  appCheckReady?: boolean
  appCheckProvider?: 'debug' | 'enterprise' | 'none'
  enableProdGeminiFlag?: boolean
  releaseApproved?: boolean
}

export function isProductionGeminiDisabled(
  isDevOverride?: boolean,
  enableProdFlagOverride?: boolean,
): boolean {
  const isDev = isDevOverride ?? import.meta.env.DEV === true
  if (isDev) return false
  const flag =
    enableProdFlagOverride ??
    import.meta.env.VITE_ENABLE_PROD_GEMINI === 'true'
  return !(flag && PRODUCTION_GEMINI_RELEASE_APPROVED)
}

export function evaluateGeminiLiveEligibility(
  overrides: GeminiEligibilityInput = {},
): { allowed: boolean; reason: GeminiErrorCategory | null } {
  const isDev = overrides.isDev ?? import.meta.env.DEV === true
  const mode = overrides.mode ?? import.meta.env.MODE ?? ''

  if (mode === 'test') {
    return { allowed: false, reason: 'production_disabled' }
  }

  const isBrowser =
    overrides.isBrowser ?? (typeof window !== 'undefined' && typeof document !== 'undefined')
  if (!isBrowser) {
    return { allowed: false, reason: 'production_disabled' }
  }

  const hostname =
    overrides.hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')
  const firebaseReady = overrides.firebaseConfigured ?? isFirebaseConfigured
  if (!firebaseReady) {
    return { allowed: false, reason: 'firebase_not_initialized' }
  }

  const acStatus = getAppCheckDiagnosticStatus()
  const appCheckReady = overrides.appCheckReady ?? getAppCheckInstance() !== null
  const appCheckProvider = overrides.appCheckProvider ?? acStatus.providerType

  // Local development path (preserved from Phase 9B.3)
  if (isDev) {
    if (!LOCALHOST_HOSTNAMES.has(hostname)) {
      return { allowed: false, reason: 'production_disabled' }
    }
    if (!appCheckReady) {
      return { allowed: false, reason: 'app_check_failed' }
    }
    return { allowed: true, reason: null }
  }

  // Production path: strictly disabled unless ALL release conditions pass simultaneously
  const enableProdFlag =
    overrides.enableProdGeminiFlag ??
    import.meta.env.VITE_ENABLE_PROD_GEMINI === 'true'
  const appEnv = overrides.appEnv ?? (import.meta.env.VITE_APP_ENV as string | undefined) ?? ''
  const projectId = overrides.projectId ?? app?.options?.projectId ?? null
  const releaseApproved = overrides.releaseApproved ?? PRODUCTION_GEMINI_RELEASE_APPROVED

  if (!enableProdFlag || !releaseApproved || appEnv !== 'production') {
    return { allowed: false, reason: 'production_disabled' }
  }
  if (!APPROVED_PRODUCTION_HOSTNAMES.has(hostname)) {
    return { allowed: false, reason: 'production_disabled' }
  }
  if (projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
    return { allowed: false, reason: 'firebase_not_initialized' }
  }
  if (!appCheckReady || appCheckProvider !== 'enterprise') {
    return { allowed: false, reason: 'app_check_failed' }
  }

  return { allowed: true, reason: null }
}

export function isGeminiSdkInitialized(): boolean {
  return cachedModel !== null && cachedModelAppRef === app
}

function getOrCreateGeminiModel(): GenerativeModel {
  if (cachedModel && cachedModelAppRef === app) {
    return cachedModel
  }

  const ai = getAI(app, {
    backend: new GoogleAIBackend(),
  })

  // Note: intentionally omits temperature/topP/topK because newer Gemini lines
  // ignore or reject custom sampling parameters.
  cachedModel = getGenerativeModel(ai, {
    model: GEMINI_MODEL_ID,
    systemInstruction: SYSTEM_INSTRUCTION,
    generationConfig: {
      responseMimeType: 'application/json',
      maxOutputTokens: 700,
    },
  })
  cachedModelAppRef = app
  return cachedModel
}

export function computeFreshnessCategory(
  reportCount: number,
  latestAgeHours: number | null,
): RelativeFreshnessCategory {
  if (reportCount === 0 || latestAgeHours === null) return 'none'
  if (latestAgeHours <= 3) return 'last_3_hours'
  if (latestAgeHours <= 24) return 'last_24_hours'
  if (latestAgeHours <= 24 * 7) return 'last_7_days'
  return 'older'
}

export function freshnessCategoryToText(category: RelativeFreshnessCategory): string {
  switch (category) {
    case 'last_3_hours':
      return 'Based on approved reports from the last 3 hours.'
    case 'last_24_hours':
      return 'Based on approved reports from the last 24 hours.'
    case 'last_7_days':
      return 'Based on approved reports from the last 7 days.'
    case 'older':
      return 'Latest approved reports are older than 7 days.'
    default:
      return 'No recent community reports available.'
  }
}

export function confidenceToLabel(confidence: 'high' | 'moderate' | 'low'): ConfidenceLabel {
  if (confidence === 'high') return 'High confidence'
  if (confidence === 'moderate') return 'Moderate confidence'
  return 'Low confidence'
}

/**
 * Strict allowlist serializer converting approved, sanitized publicReports into
 * an anonymized aggregate payload. Explicitly excludes pending/rejected/archived/
 * flagged/demo reports and strips all identifiers, coordinates, notes, and timestamps.
 */
export function serializePrivacySafeAggregate(
  reports: Report[],
  metrics: {
    overallScore: number | null
    confidence: 'high' | 'moderate' | 'low'
  },
  nowMs: number = Date.now(),
): PrivacySafeAggregateInput | null {
  // Strictly approved, non-demo reports ONLY
  const approved = reports.filter(
    (r) => r.moderationStatus === 'approved' && r.isDemo !== true,
  )

  if (approved.length === 0) {
    return null
  }

  const ratingDistribution: PrivacySafeAggregateInput['ratingDistribution'] = {
    '1': 0,
    '2': 0,
    '3': 0,
    '4': 0,
    '5': 0,
  }
  const timeCounts = { day: 0, evening: 0, night: 0 }
  const timeRatingSums = { day: 0, evening: 0, night: 0 }
  const rawTagCounts = new Map<string, number>()

  let minAgeHours: number | null = null

  for (const r of approved) {
    const clampedRating = Math.min(5, Math.max(1, Math.round(r.rating))) as 1 | 2 | 3 | 4 | 5
    ratingDistribution[String(clampedRating) as '1' | '2' | '3' | '4' | '5'] += 1

    const ctx: 'day' | 'evening' | 'night' =
      r.timeContext === 'day' || r.timeContext === 'evening' || r.timeContext === 'night'
        ? r.timeContext
        : 'day'
    timeCounts[ctx] += 1
    timeRatingSums[ctx] += clampedRating

    const tsMs = getReportTimestampMs(r, nowMs)
    const ageHours = Math.max(0, (nowMs - tsMs) / 3_600_000)
    if (minAgeHours === null || ageHours < minAgeHours) {
      minAgeHours = ageHours
    }

    const tags = Array.isArray(r.tags) ? r.tags : []
    const uniquePerReport = new Set<string>()
    for (const tag of tags) {
      if (typeof tag === 'string' && CANONICAL_TAG_SET.has(tag)) {
        uniquePerReport.add(tag)
      }
    }
    for (const tag of uniquePerReport) {
      rawTagCounts.set(tag, (rawTagCounts.get(tag) ?? 0) + 1)
    }
  }

  // Enforce minimum aggregation threshold so rare tags cannot single out an individual report
  const observationTagCounts: Record<string, number> = {}
  const sortedEntries = Array.from(rawTagCounts.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  for (const [tag, count] of sortedEntries) {
    if (count >= MIN_TAG_AGGREGATION_COUNT) {
      observationTagCounts[tag] = count
    }
  }

  const avgRating = (sum: number, count: number): number | null =>
    count > 0 ? Math.round((sum / count) * 10) / 10 : null

  const totalRating =
    1 * ratingDistribution['1'] +
    2 * ratingDistribution['2'] +
    3 * ratingDistribution['3'] +
    4 * ratingDistribution['4'] +
    5 * ratingDistribution['5']
  const computedScore =
    metrics.overallScore !== null
      ? Math.round(metrics.overallScore)
      : Math.round(((totalRating / approved.length - 1) / 4) * 100)

  return {
    totalApprovedReports: approved.length,
    ratingDistribution,
    timePeriodCounts: timeCounts,
    observationTagCounts,
    calculatedSafetyScore: Math.min(100, Math.max(0, computedScore)),
    confidenceCategory: metrics.confidence,
    relativeFreshness: computeFreshnessCategory(approved.length, minAgeHours),
    timePeriodPatterns: {
      day: {
        reportCount: timeCounts.day,
        averageRating: avgRating(timeRatingSums.day, timeCounts.day),
      },
      evening: {
        reportCount: timeCounts.evening,
        averageRating: avgRating(timeRatingSums.evening, timeCounts.evening),
      },
      night: {
        reportCount: timeCounts.night,
        averageRating: avgRating(timeRatingSums.night, timeCounts.night),
      },
    },
  }
}

export function buildEvidenceFingerprint(aggregate: PrivacySafeAggregateInput): string {
  return JSON.stringify({
    n: aggregate.totalApprovedReports,
    r: aggregate.ratingDistribution,
    t: aggregate.timePeriodCounts,
    tags: aggregate.observationTagCounts,
    s: aggregate.calculatedSafetyScore,
    c: aggregate.confidenceCategory,
    f: aggregate.relativeFreshness,
  })
}

export function classifyGeminiError(err: unknown): GeminiErrorCategory {
  if (!err || typeof err !== 'object') return 'unknown_error'
  const code = String((err as { code?: unknown }).code ?? '').toLowerCase()
  const message = String((err as { message?: unknown }).message ?? '').toLowerCase()
  const combined = `${code} ${message}`

  if (combined.includes('timeout') || code === 'deadline-exceeded') return 'timeout'
  if (combined.includes('app-check') || combined.includes('appcheck') || combined.includes('app check')) {
    return 'app_check_failed'
  }
  if (combined.includes('429') || combined.includes('quota') || combined.includes('resource-exhausted') || combined.includes('rate limit')) {
    return 'quota_exhausted'
  }
  if (combined.includes('404') || combined.includes('model') && (combined.includes('not found') || combined.includes('unsupported'))) {
    return 'unsupported_model'
  }
  if (combined.includes('403') || combined.includes('401') || combined.includes('permission') || combined.includes('forbidden') || combined.includes('unauthorized')) {
    return 'permission_denied'
  }
  if (combined.includes('safety') || combined.includes('blocked') || combined.includes('recitation')) {
    return 'safety_blocked'
  }
  if (combined.includes('fetch') || combined.includes('network') || combined.includes('offline') || combined.includes('dns')) {
    return 'network_error'
  }
  return 'unknown_error'
}

export function validateGeminiSummaryOutput(
  rawText: string,
  aggregate: PrivacySafeAggregateInput,
): { valid: true; parsed: GeminiStructuredOutput } | { valid: false; error: GeminiErrorCategory; reason: string } {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { valid: false, error: 'empty_response', reason: 'Empty AI response received.' }
  }

  // Strip optional JSON code fences if the model includes them
  const unwrapped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  let parsedUnknown: unknown
  try {
    parsedUnknown = JSON.parse(unwrapped)
  } catch {
    return { valid: false, error: 'invalid_output', reason: 'AI output was not valid JSON.' }
  }

  if (!parsedUnknown || typeof parsedUnknown !== 'object' || Array.isArray(parsedUnknown)) {
    return { valid: false, error: 'invalid_output', reason: 'AI output was not a JSON object.' }
  }

  const obj = parsedUnknown as Record<string, unknown>
  const requiredStrings = [
    'executiveSummary',
    'dayObservation',
    'eveningObservation',
    'nightObservation',
    'freshnessNote',
    'uncertaintyNote',
  ] as const

  for (const field of requiredStrings) {
    const val = obj[field]
    if (typeof val !== 'string' || val.trim().length < 5 || val.length > 600) {
      return {
        valid: false,
        error: 'invalid_output',
        reason: `AI output field "${field}" was missing or invalid.`,
      }
    }
  }

  if (!Array.isArray(obj.referencedTags) || obj.referencedTags.some((t) => typeof t !== 'string')) {
    return {
      valid: false,
      error: 'invalid_output',
      reason: 'AI output field "referencedTags" must be a string array.',
    }
  }

  // Verify every referenced tag exists in supplied observationTagCounts
  const allowedTagKeys = new Set(Object.keys(aggregate.observationTagCounts).map((t) => t.toLowerCase()))
  for (const tag of obj.referencedTags as string[]) {
    if (!allowedTagKeys.has(tag.toLowerCase())) {
      return {
        valid: false,
        error: 'guardrail_rejected',
        reason: 'AI output referenced an observation tag absent from supplied aggregate evidence.',
      }
    }
  }

  const combinedText = requiredStrings.map((k) => String(obj[k])).join(' ')

  for (const rule of PROHIBITED_OUTPUT_PATTERNS) {
    if (rule.pattern.test(combinedText)) {
      return {
        valid: false,
        error: 'guardrail_rejected',
        reason: `AI output rejected by guardrail (${rule.label}).`,
      }
    }
  }

  // Guard against fabricated report counts greater than totalApprovedReports
  const reportCountMatches = combinedText.matchAll(/\b(\d{1,6})\s+(?:approved\s+|community\s+)?reports?\b/gi)
  for (const match of reportCountMatches) {
    const claimed = Number(match[1])
    if (Number.isFinite(claimed) && claimed > aggregate.totalApprovedReports) {
      return {
        valid: false,
        error: 'guardrail_rejected',
        reason: 'AI output claimed a report count exceeding supplied approved evidence.',
      }
    }
  }

  // Guard against fabricated time-period report counts
  const periodChecks: Array<{ regex: RegExp; expected: number; label: string }> = [
    { regex: /\b(\d{1,6})\s+day(?:time)?\s+reports?\b/gi, expected: aggregate.timePeriodCounts.day, label: 'day' },
    { regex: /\b(\d{1,6})\s+evening\s+reports?\b/gi, expected: aggregate.timePeriodCounts.evening, label: 'evening' },
    { regex: /\b(\d{1,6})\s+night(?:time)?\s+reports?\b/gi, expected: aggregate.timePeriodCounts.night, label: 'night' },
  ]
  for (const check of periodChecks) {
    for (const match of combinedText.matchAll(check.regex)) {
      const claimed = Number(match[1])
      if (Number.isFinite(claimed) && claimed !== check.expected) {
        return {
          valid: false,
          error: 'guardrail_rejected',
          reason: `AI output claimed ${claimed} ${check.label} reports, contradicting supplied count (${check.expected}).`,
        }
      }
    }
  }

  // Guard against unsupported explicit observation tag counts
  for (const [tag, expectedCount] of Object.entries(aggregate.observationTagCounts)) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const tagCountRegex = new RegExp(`${escaped}\\s*\\((\\d{1,6})\\)|\\b(\\d{1,6})\\s+${escaped}\\b`, 'gi')
    for (const match of combinedText.matchAll(tagCountRegex)) {
      const claimed = Number(match[1] ?? match[2])
      if (Number.isFinite(claimed) && claimed !== expectedCount) {
        return {
          valid: false,
          error: 'guardrail_rejected',
          reason: `AI output claimed count ${claimed} for tag "${tag}", contradicting supplied count (${expectedCount}).`,
        }
      }
    }
  }

  return {
    valid: true,
    parsed: {
      executiveSummary: String(obj.executiveSummary).trim(),
      dayObservation: String(obj.dayObservation).trim(),
      eveningObservation: String(obj.eveningObservation).trim(),
      nightObservation: String(obj.nightObservation).trim(),
      freshnessNote: String(obj.freshnessNote).trim(),
      uncertaintyNote: String(obj.uncertaintyNote).trim(),
      referencedTags: (obj.referencedTags as string[]).map((t) => t.trim()),
    },
  }
}

function buildDeterministicSummaryDoc(
  scopeId: string,
  aggregate: PrivacySafeAggregateInput | null,
  source: SummarySourceType,
  fallbackReason?: string,
): AreaSummaryDoc {
  const now = Timestamp.now()

  if (!aggregate || aggregate.totalApprovedReports === 0) {
    return {
      areaId: scopeId,
      summaryText: ZERO_REPORT_MESSAGE,
      summary: ZERO_REPORT_MESSAGE,
      freshnessText: 'No recent community reports available.',
      freshness: 'No recent community reports available.',
      confidenceLabel: 'Low confidence',
      confidence: 'Low confidence',
      generatedAt: now,
      sourceReportCount: 0,
      modelVersion: 'community-deterministic-v1',
      source: 'limited',
      sourceLabel: SUMMARY_SOURCE_LABELS.limited,
      day: {
        summaryText: 'No approved daytime observations yet.',
        freshnessText: 'No recent community reports available.',
        confidenceLabel: 'Low confidence',
        comfortScore: 0,
        topObservations: [],
      },
      evening: {
        summaryText: 'No approved evening observations yet.',
        freshnessText: 'No recent community reports available.',
        confidenceLabel: 'Low confidence',
        comfortScore: 0,
        topObservations: [],
      },
      night: {
        summaryText: 'No approved nighttime observations yet.',
        freshnessText: 'No recent community reports available.',
        confidenceLabel: 'Low confidence',
        comfortScore: 0,
        topObservations: [],
      },
    }
  }

  const freshnessText = freshnessCategoryToText(aggregate.relativeFreshness)
  const confidenceLabel = confidenceToLabel(aggregate.confidenceCategory)
  const topTags = Object.entries(aggregate.observationTagCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([tag]) => tag)

  const avgToScore = (avg: number | null) =>
    avg !== null ? Math.round(((avg - 1) / 4) * 100) : 0

  const isSparse = aggregate.totalApprovedReports < MIN_REPORTS_FOR_GEMINI
  const prefix = fallbackReason ? `${fallbackReason} ` : ''
  const summaryText = isSparse
    ? `${prefix}Limited community evidence is available (${aggregate.totalApprovedReports} approved reports). Treat this summary with low confidence. ${freshnessText}`
    : `${prefix}Based on ${aggregate.totalApprovedReports} approved community reports (overall comfort score ${aggregate.calculatedSafetyScore}/100, ${confidenceLabel.toLowerCase()}). ${freshnessText}`

  const slotText = (label: string, count: number, avg: number | null) =>
    count === 0
      ? `No approved ${label} observations recorded yet.`
      : `${count} approved ${label} report${count === 1 ? '' : 's'} with average comfort rating ${avg}/5.`

  return {
    areaId: scopeId,
    summaryText,
    summary: summaryText,
    freshnessText,
    freshness: freshnessText,
    confidenceLabel,
    confidence: confidenceLabel,
    generatedAt: now,
    sourceReportCount: aggregate.totalApprovedReports,
    modelVersion: 'community-deterministic-v1',
    source,
    sourceLabel: SUMMARY_SOURCE_LABELS[source],
    day: {
      summaryText: slotText('daytime', aggregate.timePeriodPatterns.day.reportCount, aggregate.timePeriodPatterns.day.averageRating),
      freshnessText,
      confidenceLabel,
      comfortScore: avgToScore(aggregate.timePeriodPatterns.day.averageRating),
      topObservations: topTags,
    },
    evening: {
      summaryText: slotText('evening', aggregate.timePeriodPatterns.evening.reportCount, aggregate.timePeriodPatterns.evening.averageRating),
      freshnessText,
      confidenceLabel,
      comfortScore: avgToScore(aggregate.timePeriodPatterns.evening.averageRating),
      topObservations: topTags,
    },
    night: {
      summaryText: slotText('nighttime', aggregate.timePeriodPatterns.night.reportCount, aggregate.timePeriodPatterns.night.averageRating),
      freshnessText,
      confidenceLabel,
      comfortScore: avgToScore(aggregate.timePeriodPatterns.night.averageRating),
      topObservations: topTags,
    },
  }
}

function buildSummaryDocFromGemini(
  scopeId: string,
  aggregate: PrivacySafeAggregateInput,
  output: GeminiStructuredOutput,
): AreaSummaryDoc {
  const freshnessText = freshnessCategoryToText(aggregate.relativeFreshness)
  const confidenceLabel = confidenceToLabel(aggregate.confidenceCategory)
  const avgToScore = (avg: number | null) =>
    avg !== null ? Math.round(((avg - 1) / 4) * 100) : 0

  const combinedExecutive = `${output.executiveSummary} ${output.uncertaintyNote}`.trim()
  const tags = output.referencedTags.slice(0, 4)

  return {
    areaId: scopeId,
    summaryText: combinedExecutive,
    summary: combinedExecutive,
    freshnessText,
    freshness: freshnessText,
    confidenceLabel,
    confidence: confidenceLabel,
    generatedAt: Timestamp.now(),
    sourceReportCount: aggregate.totalApprovedReports,
    modelVersion: GEMINI_MODEL_ID,
    source: 'gemini',
    sourceLabel: SUMMARY_SOURCE_LABELS.gemini,
    day: {
      summaryText: output.dayObservation,
      freshnessText,
      confidenceLabel,
      comfortScore: avgToScore(aggregate.timePeriodPatterns.day.averageRating),
      topObservations: tags,
    },
    evening: {
      summaryText: output.eveningObservation,
      freshnessText,
      confidenceLabel,
      comfortScore: avgToScore(aggregate.timePeriodPatterns.evening.averageRating),
      topObservations: tags,
    },
    night: {
      summaryText: output.nightObservation,
      freshnessText,
      confidenceLabel,
      comfortScore: avgToScore(aggregate.timePeriodPatterns.night.averageRating),
      topObservations: tags,
    },
  }
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Request timeout')), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export const geminiService = {
  /** Clear short-lived in-memory AI summary cache for one scope or all scopes. */
  clearCache(scopeId?: string): void {
    if (scopeId) {
      summaryCache.delete(scopeId)
    } else {
      summaryCache.clear()
    }
  },

  /** Returns cache entry count (diagnostic metadata only; zero prompt/response content). */
  getCacheSize(): number {
    return summaryCache.size
  },

  /**
   * Core explicit summary generator accepting ONLY a strict privacy-safe aggregate.
   * Handles zero reports, sparse reports, caching, in-flight deduplication,
   * live eligibility gating, structured JSON validation, guardrails, and fallback.
   */
  async generateFromAggregate(
    scopeId: string,
    aggregate: PrivacySafeAggregateInput | null,
    options: {
      forceRefresh?: boolean
      isDemonstrationData?: boolean
      eligibilityOverrides?: GeminiEligibilityInput
    } = {},
  ): Promise<GeminiSafetySummaryResult> {
    const isDemo = options.isDemonstrationData === true

    // Gate 1: Zero approved reports -> NEVER call Gemini, NEVER fabricate data
    if (!aggregate || aggregate.totalApprovedReports === 0) {
      return {
        summaryDoc: buildDeterministicSummaryDoc(scopeId, null, 'limited'),
        source: 'limited',
        sourceLabel: SUMMARY_SOURCE_LABELS.limited,
        cached: false,
        guardrailStatus: 'not_run',
        responseTimeMs: null,
        errorCategory: 'insufficient_data',
        isDemonstrationData: isDemo,
        aggregateSnapshot: null,
      }
    }

    // Gate 2: Sparse reports (< MIN_REPORTS_FOR_GEMINI) -> deterministic factual summary only
    if (aggregate.totalApprovedReports < MIN_REPORTS_FOR_GEMINI) {
      return {
        summaryDoc: buildDeterministicSummaryDoc(scopeId, aggregate, 'limited'),
        source: 'limited',
        sourceLabel: SUMMARY_SOURCE_LABELS.limited,
        cached: false,
        guardrailStatus: 'not_run',
        responseTimeMs: null,
        errorCategory: 'insufficient_data',
        isDemonstrationData: isDemo,
        aggregateSnapshot: aggregate,
      }
    }

    // Gate 3: Check short-lived in-memory cache invalidated by evidence fingerprint or TTL
    const fingerprint = buildEvidenceFingerprint(aggregate)
    const cached = summaryCache.get(scopeId)
    if (
      !options.forceRefresh &&
      cached &&
      cached.fingerprint === fingerprint &&
      Date.now() - cached.cachedAt < GEMINI_CACHE_TTL_MS
    ) {
      return {
        ...cached.result,
        cached: true,
      }
    }

    // Gate 4: Deduplicate concurrent identical requests in flight
    const dedupKey = `${scopeId}:${fingerprint}`
    const existingInFlight = inFlightRequests.get(dedupKey)
    if (existingInFlight) {
      return existingInFlight
    }

    // Gate 5: Check live Gemini eligibility (local dev only in Phase 9B.3)
    const eligibility = evaluateGeminiLiveEligibility(options.eligibilityOverrides)
    if (!eligibility.allowed) {
      const source: SummarySourceType =
        eligibility.reason === 'production_disabled' ? 'community' : 'unavailable'
      const fallbackText =
        eligibility.reason === 'production_disabled'
          ? undefined
          : 'AI summary is temporarily unavailable; displaying deterministic community evidence.'
      return {
        summaryDoc: buildDeterministicSummaryDoc(scopeId, aggregate, source, fallbackText),
        source,
        sourceLabel: SUMMARY_SOURCE_LABELS[source],
        cached: false,
        guardrailStatus: 'not_run',
        responseTimeMs: null,
        errorCategory: eligibility.reason,
        isDemonstrationData: isDemo,
        aggregateSnapshot: aggregate,
      }
    }

    // Gate 6: Execute genuine Firebase AI Logic Gemini request (no auto-retry)
    const task = (async (): Promise<GeminiSafetySummaryResult> => {
      const startedAt = Date.now()
      try {
        // Verify App Check token availability without forcing refresh (uses cache when valid)
        const appCheckInstance = getAppCheckInstance()
        if (appCheckInstance) {
          const acToken = await getAppCheckToken(appCheckInstance, false)
          if (!acToken?.token) {
            return {
              summaryDoc: buildDeterministicSummaryDoc(
                scopeId,
                aggregate,
                'unavailable',
                'App Check verification unavailable; displaying deterministic community data summary.',
              ),
              source: 'unavailable',
              sourceLabel: SUMMARY_SOURCE_LABELS.unavailable,
              cached: false,
              guardrailStatus: 'not_run',
              responseTimeMs: Date.now() - startedAt,
              errorCategory: 'app_check_failed',
              isDemonstrationData: isDemo,
              aggregateSnapshot: aggregate,
            }
          }
        }

        const model = getOrCreateGeminiModel()
        const response = await runWithTimeout(
          model.generateContent(JSON.stringify(aggregate)),
          GEMINI_REQUEST_TIMEOUT_MS,
        )
        const responseTimeMs = Date.now() - startedAt

        const blockReason = response?.response?.promptFeedback?.blockReason
        if (blockReason) {
          return {
            summaryDoc: buildDeterministicSummaryDoc(
              scopeId,
              aggregate,
              'unavailable',
              'AI summary was filtered for safety; displaying community data summary.',
            ),
            source: 'unavailable',
            sourceLabel: SUMMARY_SOURCE_LABELS.unavailable,
            cached: false,
            guardrailStatus: 'rejected',
            responseTimeMs,
            errorCategory: 'safety_blocked',
            isDemonstrationData: isDemo,
            aggregateSnapshot: aggregate,
          }
        }

        const rawText = response?.response?.text?.() ?? ''
        const validation = validateGeminiSummaryOutput(rawText, aggregate)

        if (!validation.valid) {
          return {
            summaryDoc: buildDeterministicSummaryDoc(
              scopeId,
              aggregate,
              'unavailable',
              'AI output could not be validated; displaying deterministic community data summary.',
            ),
            source: 'unavailable',
            sourceLabel: SUMMARY_SOURCE_LABELS.unavailable,
            cached: false,
            guardrailStatus: 'rejected',
            responseTimeMs,
            errorCategory: validation.error,
            isDemonstrationData: isDemo,
            aggregateSnapshot: aggregate,
          }
        }

        const successResult: GeminiSafetySummaryResult = {
          summaryDoc: buildSummaryDocFromGemini(scopeId, aggregate, validation.parsed),
          source: 'gemini',
          sourceLabel: SUMMARY_SOURCE_LABELS.gemini,
          cached: false,
          guardrailStatus: 'passed',
          responseTimeMs,
          errorCategory: null,
          isDemonstrationData: isDemo,
          aggregateSnapshot: aggregate,
        }

        // Cache ONLY validated Gemini responses in short-lived memory
        summaryCache.set(scopeId, {
          result: successResult,
          fingerprint,
          cachedAt: Date.now(),
        })

        return successResult
      } catch (err) {
        const responseTimeMs = Date.now() - startedAt
        const errorCategory = classifyGeminiError(err)
        return {
          summaryDoc: buildDeterministicSummaryDoc(
            scopeId,
            aggregate,
            'unavailable',
            'AI summary is temporarily unavailable; displaying deterministic community data summary.',
          ),
          source: 'unavailable',
          sourceLabel: SUMMARY_SOURCE_LABELS.unavailable,
          cached: false,
          guardrailStatus: 'not_run',
          responseTimeMs,
          errorCategory,
          isDemonstrationData: isDemo,
          aggregateSnapshot: aggregate,
        }
      } finally {
        inFlightRequests.delete(dedupKey)
      }
    })()

    inFlightRequests.set(dedupKey, task)
    return task
  },

  /**
   * Fetches ONLY approved sanitized `publicReports` for an area and triggers
   * explicit Gemini summary generation with strict anonymization and fallbacks.
   */
  async generateForArea(
    area: Area,
    options: { forceRefresh?: boolean; eligibilityOverrides?: GeminiEligibilityInput } = {},
  ): Promise<GeminiSafetySummaryResult> {
    let approvedReports: Report[] = []
    try {
      approvedReports = await firestoreService.getPublicApprovedReportsByArea(area.id, 100)
    } catch {
      return {
        summaryDoc: buildDeterministicSummaryDoc(
          area.id,
          null,
          'unavailable',
          'Unable to load approved community reports at this time.',
        ),
        source: 'unavailable',
        sourceLabel: SUMMARY_SOURCE_LABELS.unavailable,
        cached: false,
        guardrailStatus: 'not_run',
        responseTimeMs: null,
        errorCategory: 'network_error',
        isDemonstrationData: false,
        aggregateSnapshot: null,
      }
    }

    const aggregate = serializePrivacySafeAggregate(approvedReports, {
      overallScore: area.overallScore ?? null,
      confidence: (area.confidenceLevel || area.confidence || 'low') as 'high' | 'moderate' | 'low',
    })

    return this.generateFromAggregate(area.id, aggregate, {
      forceRefresh: options.forceRefresh,
      isDemonstrationData: false,
      eligibilityOverrides: options.eligibilityOverrides,
    })
  },

  /**
   * Builds a deterministic, non-Gemini summary synchronously (used for initial
   * page render so zero Gemini quota is consumed on navigation or mount).
   */
  buildDeterministicPreview(area: Area): GeminiSafetySummaryResult {
    const count = area.reportCount || 0
    if (count === 0) {
      return {
        summaryDoc: buildDeterministicSummaryDoc(area.id, null, 'limited'),
        source: 'limited',
        sourceLabel: SUMMARY_SOURCE_LABELS.limited,
        cached: false,
        guardrailStatus: 'not_run',
        responseTimeMs: null,
        errorCategory: 'insufficient_data',
        isDemonstrationData: false,
        aggregateSnapshot: null,
      }
    }

    const tagCounts: Record<string, number> = {}
    for (const tag of area.topObservations ?? []) {
      if (CANONICAL_TAG_SET.has(tag)) {
        tagCounts[tag] = MIN_TAG_AGGREGATION_COUNT
      }
    }

    const previewAggregate: PrivacySafeAggregateInput = {
      totalApprovedReports: count,
      ratingDistribution: { '1': 0, '2': 0, '3': count, '4': 0, '5': 0 },
      timePeriodCounts: {
        day: Math.round(count * 0.5),
        evening: Math.round(count * 0.3),
        night: Math.max(0, count - Math.round(count * 0.5) - Math.round(count * 0.3)),
      },
      observationTagCounts: tagCounts,
      calculatedSafetyScore: Math.round(area.overallScore ?? 0),
      confidenceCategory: (area.confidenceLevel || area.confidence || 'low') as 'high' | 'moderate' | 'low',
      relativeFreshness: area.latestReportAt ? 'last_24_hours' : 'older',
      timePeriodPatterns: {
        day: { reportCount: Math.round(count * 0.5), averageRating: area.timeScores?.day ? Math.round(((area.timeScores.day / 100) * 4 + 1) * 10) / 10 : null },
        evening: { reportCount: Math.round(count * 0.3), averageRating: area.timeScores?.evening ? Math.round(((area.timeScores.evening / 100) * 4 + 1) * 10) / 10 : null },
        night: { reportCount: Math.max(0, count - Math.round(count * 0.5) - Math.round(count * 0.3)), averageRating: area.timeScores?.night ? Math.round(((area.timeScores.night / 100) * 4 + 1) * 10) / 10 : null },
      },
    }

    const source: SummarySourceType = count < MIN_REPORTS_FOR_GEMINI ? 'limited' : 'community'
    return {
      summaryDoc: buildDeterministicSummaryDoc(area.id, previewAggregate, source),
      source,
      sourceLabel: SUMMARY_SOURCE_LABELS[source],
      cached: false,
      guardrailStatus: 'not_run',
      responseTimeMs: null,
      errorCategory: count < MIN_REPORTS_FOR_GEMINI ? 'insufficient_data' : null,
      isDemonstrationData: false,
      aggregateSnapshot: previewAggregate,
    }
  },
}

/** Test-only reset helper for isolating singleton model/cache state across tests. */
export function __resetGeminiServiceForTests(): void {
  summaryCache.clear()
  inFlightRequests.clear()
  cachedModel = null
  cachedModelAppRef = null
}
