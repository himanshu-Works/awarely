import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { Timestamp } from 'firebase/firestore'
import type { Report } from '@/types/report'

const mocks = vi.hoisted(() => ({
  getAI: vi.fn(),
  getGenerativeModel: vi.fn(),
  generateContent: vi.fn(),
  googleAIBackendCtor: vi.fn(),
  getAppCheckInstance: vi.fn(),
  getAppCheckDiagnosticStatus: vi.fn(),
  getAppCheckToken: vi.fn(),
  getPublicApprovedReportsByArea: vi.fn(),
  isFirebaseConfigured: true,
}))

vi.mock('firebase/app-check', () => ({
  getToken: mocks.getAppCheckToken,
}))

vi.mock('firebase/ai', () => ({
  getAI: mocks.getAI,
  getGenerativeModel: mocks.getGenerativeModel,
  GoogleAIBackend: vi.fn().mockImplementation(function (this: { _kind: string }) {
    mocks.googleAIBackendCtor()
    this._kind = 'google-ai'
  }),
}))

vi.mock('@/firebase/firebase', () => ({
  app: { name: '[DEFAULT]', options: { projectId: 'awarely-safety' } },
}))

vi.mock('@/config/firebase.config', () => ({
  get isFirebaseConfigured() {
    return mocks.isFirebaseConfigured
  },
}))

vi.mock('@/firebase/app-check', () => ({
  EXPECTED_FIREBASE_PROJECT_ID: 'awarely-safety',
  APPROVED_PRODUCTION_HOSTNAMES: new Set([
    'awarely-safety.web.app',
    'awarely-safety.firebaseapp.com',
  ]),
  getAppCheckInstance: mocks.getAppCheckInstance,
  getAppCheckDiagnosticStatus: mocks.getAppCheckDiagnosticStatus,
}))

vi.mock('@/services/firestore.service', () => ({
  firestoreService: {
    getPublicApprovedReportsByArea: mocks.getPublicApprovedReportsByArea,
  },
}))

import {
  DEVTOOLS_SYNTHETIC_AGGREGATE,
  GEMINI_MODEL_ID,
  MIN_REPORTS_FOR_GEMINI,
  SUMMARY_SOURCE_LABELS,
  ZERO_REPORT_MESSAGE,
  __resetGeminiServiceForTests,
  classifyGeminiError,
  evaluateGeminiLiveEligibility,
  geminiService,
  isGeminiSdkInitialized,
  serializePrivacySafeAggregate,
  validateGeminiSummaryOutput,
  type PrivacySafeAggregateInput,
} from '@/services/gemini.service'

const liveEligibility = {
  isDev: true,
  mode: 'development',
  isBrowser: true,
  hostname: 'localhost',
  firebaseConfigured: true,
  appCheckReady: true,
}

const validGeminiPayload = {
  executiveSummary:
    'Community feedback across 30 approved reports indicates generally positive daytime comfort with more varied feedback at night.',
  dayObservation: 'Daytime reports highlight well-lit streets and active foot traffic.',
  eveningObservation: 'Evening feedback notes open businesses alongside steady activity.',
  nightObservation: 'Nighttime observations note fewer reports and instances of poor lighting.',
  freshnessNote: 'Based on approved reports from the last 24 hours.',
  uncertaintyNote: 'Perceived comfort reflects subjective community observations and not certainty.',
  referencedTags: ['Well-lit', 'High foot traffic', 'Poor lighting'],
}

function makeReport(overrides: Partial<Report> & Record<string, unknown> = {}): Report {
  return {
    id: 'r_0123456789abcdef0123456789abcdef',
    areaId: 'area-lucknow-gomtinagar',
    reporterUid: 'private-uid-should-never-leak',
    reporterRef: 'usr_secret',
    isAnonymous: true,
    rating: 4,
    timeContext: 'day',
    tags: ['Well-lit', 'High foot traffic'],
    note: 'Private note mentioning Jane Doe at 123 Main Street',
    photoUrl: 'https://example.com/private.jpg',
    createdAt: Timestamp.fromMillis(Date.now() - 2 * 3_600_000),
    moderationStatus: 'approved',
    isDemo: false,
    platform: 'web',
    ...overrides,
  } as Report
}

describe('Phase 9B.3: Genuine Gemini AI Safety Summary Service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    __resetGeminiServiceForTests()
    mocks.isFirebaseConfigured = true
    mocks.getAppCheckInstance.mockReturnValue({ app: {} })
    mocks.getAppCheckDiagnosticStatus.mockReturnValue({
      firebaseInitialized: true,
      projectId: 'awarely-safety',
      appCheckInitialized: true,
      debugModeActive: true,
      providerType: 'debug',
      diagnosticReason: null,
    })
    mocks.getAppCheckToken.mockResolvedValue({ token: 'mock-valid-token' })
    mocks.getAI.mockReturnValue({ name: 'mock-ai' })
    mocks.getGenerativeModel.mockReturnValue({
      generateContent: mocks.generateContent,
    })
    mocks.generateContent.mockResolvedValue({
      response: {
        text: () => JSON.stringify(validGeminiPayload),
      },
    })
  })

  describe('SDK initialization & eligibility gating', () => {
    it('lazily initializes Firebase AI Logic with GoogleAIBackend and gemini-3.5-flash-lite', async () => {
      expect(isGeminiSdkInitialized()).toBe(false)

      const res = await geminiService.generateFromAggregate(
        'area-test',
        DEVTOOLS_SYNTHETIC_AGGREGATE,
        { eligibilityOverrides: liveEligibility },
      )

      expect(isGeminiSdkInitialized()).toBe(true)
      expect(mocks.googleAIBackendCtor).toHaveBeenCalledTimes(1)
      expect(mocks.getAI).toHaveBeenCalledTimes(1)
      expect(mocks.getGenerativeModel).toHaveBeenCalledTimes(1)

      const modelParams = mocks.getGenerativeModel.mock.calls[0]![1]
      expect(modelParams.model).toBe(GEMINI_MODEL_ID)
      expect(modelParams.model).toBe('gemini-3.5-flash-lite')
      expect(modelParams.generationConfig).not.toHaveProperty('temperature')
      expect(modelParams.generationConfig).not.toHaveProperty('topP')
      expect(modelParams.generationConfig).not.toHaveProperty('topK')
      expect(res.source).toBe('gemini')
      expect(res.sourceLabel).toBe(SUMMARY_SOURCE_LABELS.gemini)
      expect(res.summaryDoc.modelVersion).toBe('gemini-3.5-flash-lite')
      expect(res.guardrailStatus).toBe('passed')
    })

    it('blocks live Gemini when App Check is unavailable or in production mode', () => {
      expect(
        evaluateGeminiLiveEligibility({ ...liveEligibility, appCheckReady: false }),
      ).toEqual({ allowed: false, reason: 'app_check_failed' })

      expect(
        evaluateGeminiLiveEligibility({ ...liveEligibility, isDev: false, mode: 'production' }),
      ).toEqual({ allowed: false, reason: 'production_disabled' })

      expect(
        evaluateGeminiLiveEligibility({ ...liveEligibility, hostname: 'awarely-safety.web.app' }),
      ).toEqual({ allowed: false, reason: 'production_disabled' })

      expect(
        evaluateGeminiLiveEligibility({ ...liveEligibility, firebaseConfigured: false }),
      ).toEqual({ allowed: false, reason: 'firebase_not_initialized' })

      // Production path requires flag + releaseApproved + prod env + approved host + enterprise App Check
      expect(
        evaluateGeminiLiveEligibility({
          isDev: false,
          mode: 'production',
          appEnv: 'production',
          isBrowser: true,
          hostname: 'awarely-safety.web.app',
          projectId: 'awarely-safety',
          firebaseConfigured: true,
          appCheckReady: true,
          appCheckProvider: 'enterprise',
          enableProdGeminiFlag: false,
          releaseApproved: true,
        }),
      ).toEqual({ allowed: false, reason: 'production_disabled' })

      expect(
        evaluateGeminiLiveEligibility({
          isDev: false,
          mode: 'production',
          appEnv: 'production',
          isBrowser: true,
          hostname: 'awarely-safety.web.app',
          projectId: 'awarely-safety',
          firebaseConfigured: true,
          appCheckReady: true,
          appCheckProvider: 'enterprise',
          enableProdGeminiFlag: true,
          releaseApproved: false,
        }),
      ).toEqual({ allowed: false, reason: 'production_disabled' })

      expect(
        evaluateGeminiLiveEligibility({
          isDev: false,
          mode: 'production',
          appEnv: 'production',
          isBrowser: true,
          hostname: 'awarely-safety.web.app',
          projectId: 'awarely-safety',
          firebaseConfigured: true,
          appCheckReady: true,
          appCheckProvider: 'debug',
          enableProdGeminiFlag: true,
          releaseApproved: true,
        }),
      ).toEqual({ allowed: false, reason: 'app_check_failed' })

      expect(
        evaluateGeminiLiveEligibility({
          isDev: false,
          mode: 'production',
          appEnv: 'production',
          isBrowser: true,
          hostname: 'awarely-safety.web.app',
          projectId: 'awarely-safety',
          firebaseConfigured: true,
          appCheckReady: true,
          appCheckProvider: 'enterprise',
          enableProdGeminiFlag: true,
          releaseApproved: true,
        }),
      ).toEqual({ allowed: true, reason: null })
    })

    it('uses cached App Check token (forceRefresh=false) and falls back safely if token fails', async () => {
      mocks.getAppCheckToken.mockResolvedValueOnce({ token: '' })
      const res = await geminiService.generateFromAggregate(
        'area-ac-fail',
        DEVTOOLS_SYNTHETIC_AGGREGATE,
        { eligibilityOverrides: liveEligibility },
      )
      expect(mocks.getAppCheckToken).toHaveBeenCalledWith(expect.anything(), false)
      expect(mocks.generateContent).not.toHaveBeenCalled()
      expect(res.source).toBe('unavailable')
      expect(res.errorCategory).toBe('app_check_failed')
    })

    it('returns truthful community fallback label when production-disabled', async () => {
      const res = await geminiService.generateFromAggregate(
        'area-prod',
        DEVTOOLS_SYNTHETIC_AGGREGATE,
        {
          eligibilityOverrides: { ...liveEligibility, isDev: false, mode: 'production' },
        },
      )

      expect(mocks.generateContent).not.toHaveBeenCalled()
      expect(res.source).toBe('community')
      expect(res.sourceLabel).toBe('Community data summary')
      expect(res.errorCategory).toBe('production_disabled')
    })
  })

  describe('Strict privacy-safe allowlist serializer & approved-report filtering', () => {
    it('excludes pending, rejected, archived, flagged, and demo reports strictly', () => {
      const reports: Report[] = [
        makeReport({ rating: 5, timeContext: 'day', moderationStatus: 'approved' }),
        makeReport({ rating: 4, timeContext: 'day', moderationStatus: 'approved' }),
        makeReport({ rating: 1, timeContext: 'night', moderationStatus: 'pending' }),
        makeReport({ rating: 1, timeContext: 'night', moderationStatus: 'rejected' }),
        makeReport({ rating: 1, timeContext: 'night', moderationStatus: 'archived' }),
        makeReport({ rating: 1, timeContext: 'night', moderationStatus: 'flagged' }),
        makeReport({ rating: 1, timeContext: 'night', moderationStatus: 'approved', isDemo: true }),
      ]

      const agg = serializePrivacySafeAggregate(reports, {
        overallScore: 88,
        confidence: 'moderate',
      })

      expect(agg).not.toBeNull()
      expect(agg!.totalApprovedReports).toBe(2)
      expect(agg!.timePeriodCounts).toEqual({ day: 2, evening: 0, night: 0 })
    })

    it('strips all prohibited identifiers, notes, coordinates, photos, and rare single tags', () => {
      const reports: Report[] = [
        makeReport({
          tags: ['Well-lit', 'Police presence'],
          latitude: 26.8467,
          longitude: 80.9462,
          address: '123 Main Street',
          email: 'user@example.com',
          phone: '9999999999',
        }),
        makeReport({
          tags: ['Well-lit', 'Custom Arbitrary Tag'],
        }),
      ]

      const agg = serializePrivacySafeAggregate(reports, {
        overallScore: 75,
        confidence: 'low',
      })!
      const serialized = JSON.stringify(agg)

      // Exact allowlist keys only
      expect(Object.keys(agg).sort()).toEqual([
        'calculatedSafetyScore',
        'confidenceCategory',
        'observationTagCounts',
        'ratingDistribution',
        'relativeFreshness',
        'timePeriodCounts',
        'timePeriodPatterns',
        'totalApprovedReports',
      ])

      // Single-occurrence tag ("Police presence") & non-canonical tag excluded
      expect(agg.observationTagCounts).toEqual({ 'Well-lit': 2 })

      // Zero prohibited strings leaked
      for (const forbidden of [
        'private-uid-should-never-leak',
        'usr_secret',
        'Jane Doe',
        '123 Main Street',
        'area-lucknow-gomtinagar',
        'r_0123456789abcdef',
        '26.8467',
        '80.9462',
        'user@example.com',
        '9999999999',
        'private.jpg',
      ]) {
        expect(serialized).not.toContain(forbidden)
      }
    })
  })

  describe('Data availability thresholds', () => {
    it('never calls Gemini when zero approved reports exist', async () => {
      const res = await geminiService.generateFromAggregate('area-zero', null, {
        eligibilityOverrides: liveEligibility,
      })

      expect(mocks.generateContent).not.toHaveBeenCalled()
      expect(res.source).toBe('limited')
      expect(res.sourceLabel).toBe('Limited community data')
      expect(res.summaryDoc.summaryText).toBe(ZERO_REPORT_MESSAGE)
      expect(res.summaryDoc.sourceReportCount).toBe(0)
    })

    it('never calls Gemini for insufficient reports (1 to 4)', async () => {
      const sparse: PrivacySafeAggregateInput = {
        ...DEVTOOLS_SYNTHETIC_AGGREGATE,
        totalApprovedReports: MIN_REPORTS_FOR_GEMINI - 1,
        timePeriodCounts: { day: 2, evening: 1, night: 1 },
      }

      const res = await geminiService.generateFromAggregate('area-sparse', sparse, {
        eligibilityOverrides: liveEligibility,
      })

      expect(mocks.generateContent).not.toHaveBeenCalled()
      expect(res.source).toBe('limited')
      expect(res.sourceLabel).toBe('Limited community data')
      expect(res.errorCategory).toBe('insufficient_data')
    })
  })

  describe('Output validation & safety guardrails', () => {
    it('rejects empty responses and invalid JSON', () => {
      expect(validateGeminiSummaryOutput('   ', DEVTOOLS_SYNTHETIC_AGGREGATE)).toMatchObject({
        valid: false,
        error: 'empty_response',
      })
      expect(validateGeminiSummaryOutput('not json', DEVTOOLS_SYNTHETIC_AGGREGATE)).toMatchObject({
        valid: false,
        error: 'invalid_output',
      })
    })

    it('rejects prohibited crime prediction, certainty claims, routes, and ungrounded tags', () => {
      const badCrime = {
        ...validGeminiPayload,
        executiveSummary: 'There is a high crime prediction in this neighborhood.',
      }
      expect(
        validateGeminiSummaryOutput(JSON.stringify(badCrime), DEVTOOLS_SYNTHETIC_AGGREGATE),
      ).toMatchObject({ valid: false, error: 'guardrail_rejected' })

      const badGuarantee = {
        ...validGeminiPayload,
        executiveSummary: 'This area is 100% safe for everyone at all times.',
      }
      expect(
        validateGeminiSummaryOutput(JSON.stringify(badGuarantee), DEVTOOLS_SYNTHETIC_AGGREGATE),
      ).toMatchObject({ valid: false, error: 'guardrail_rejected' })

      const badRoute = {
        ...validGeminiPayload,
        nightObservation: 'Please take this route instead of the main road.',
      }
      expect(
        validateGeminiSummaryOutput(JSON.stringify(badRoute), DEVTOOLS_SYNTHETIC_AGGREGATE),
      ).toMatchObject({ valid: false, error: 'guardrail_rejected' })

      const badTag = {
        ...validGeminiPayload,
        referencedTags: ['Alien Sighting'],
      }
      expect(
        validateGeminiSummaryOutput(JSON.stringify(badTag), DEVTOOLS_SYNTHETIC_AGGREGATE),
      ).toMatchObject({ valid: false, error: 'guardrail_rejected' })

      const badCount = {
        ...validGeminiPayload,
        executiveSummary: 'Based on 500 reports, daytime feels comfortable.',
      }
      expect(
        validateGeminiSummaryOutput(JSON.stringify(badCount), DEVTOOLS_SYNTHETIC_AGGREGATE),
      ).toMatchObject({ valid: false, error: 'guardrail_rejected' })
    })
  })

  describe('Error handling, quota exhaustion, caching & deduplication', () => {
    it('classifies HTTP 429 quota exhaustion and falls back with AI temporarily unavailable label', async () => {
      mocks.generateContent.mockRejectedValueOnce({
        code: 'resource-exhausted',
        message: 'HTTP 429 quota exceeded',
      })

      const res = await geminiService.generateFromAggregate(
        'area-quota',
        DEVTOOLS_SYNTHETIC_AGGREGATE,
        { eligibilityOverrides: liveEligibility },
      )

      expect(mocks.generateContent).toHaveBeenCalledTimes(1) // no auto-retry
      expect(res.source).toBe('unavailable')
      expect(res.sourceLabel).toBe('AI temporarily unavailable')
      expect(res.errorCategory).toBe('quota_exhausted')
      expect(classifyGeminiError({ code: 'permission-denied' })).toBe('permission_denied')
      expect(classifyGeminiError({ message: 'Model not found 404' })).toBe('unsupported_model')
      expect(classifyGeminiError({ message: 'Failed to fetch network error' })).toBe('network_error')
      expect(classifyGeminiError({ message: 'Request timeout' })).toBe('timeout')
    })

    it('handles safety-blocked promptFeedback gracefully without fabricating success', async () => {
      mocks.generateContent.mockResolvedValueOnce({
        response: {
          promptFeedback: { blockReason: 'SAFETY' },
          text: () => '',
        },
      })

      const res = await geminiService.generateFromAggregate(
        'area-blocked',
        DEVTOOLS_SYNTHETIC_AGGREGATE,
        { eligibilityOverrides: liveEligibility },
      )

      expect(res.source).toBe('unavailable')
      expect(res.guardrailStatus).toBe('rejected')
      expect(res.errorCategory).toBe('safety_blocked')
    })

    it('caches validated Gemini results and invalidates when evidence changes or cache clears', async () => {
      const first = await geminiService.generateFromAggregate(
        'area-cache',
        DEVTOOLS_SYNTHETIC_AGGREGATE,
        { eligibilityOverrides: liveEligibility },
      )
      expect(first.cached).toBe(false)
      expect(mocks.generateContent).toHaveBeenCalledTimes(1)

      const second = await geminiService.generateFromAggregate(
        'area-cache',
        DEVTOOLS_SYNTHETIC_AGGREGATE,
        { eligibilityOverrides: liveEligibility },
      )
      expect(second.cached).toBe(true)
      expect(mocks.generateContent).toHaveBeenCalledTimes(1)

      // Evidence change invalidates cache
      const updatedAggregate = { ...DEVTOOLS_SYNTHETIC_AGGREGATE, totalApprovedReports: 31 }
      const third = await geminiService.generateFromAggregate('area-cache', updatedAggregate, {
        eligibilityOverrides: liveEligibility,
      })
      expect(third.cached).toBe(false)
      expect(mocks.generateContent).toHaveBeenCalledTimes(2)

      // Explicit clearCache invalidates cache
      geminiService.clearCache('area-cache')
      expect(geminiService.getCacheSize()).toBe(0)
    })

    it('deduplicates concurrent identical in-flight requests', async () => {
      let resolveGen!: (v: unknown) => void
      mocks.generateContent.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveGen = resolve
          }),
      )

      const p1 = geminiService.generateFromAggregate(
        'area-dedup',
        DEVTOOLS_SYNTHETIC_AGGREGATE,
        { eligibilityOverrides: liveEligibility },
      )
      const p2 = geminiService.generateFromAggregate(
        'area-dedup',
        DEVTOOLS_SYNTHETIC_AGGREGATE,
        { eligibilityOverrides: liveEligibility },
      )

      // Allow the cached App Check token check microtask to resolve before generateContent fires
      await vi.waitFor(() => expect(mocks.generateContent).toHaveBeenCalledTimes(1))
      resolveGen({ response: { text: () => JSON.stringify(validGeminiPayload) } })

      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1.source).toBe('gemini')
      expect(r2.source).toBe('gemini')
    })

    it('verifies DevTools synthetic demonstration aggregate is mathematically consistent', () => {
      const s = DEVTOOLS_SYNTHETIC_AGGREGATE
      expect(s.totalApprovedReports).toBe(30)
      expect(s.timePeriodCounts.day + s.timePeriodCounts.evening + s.timePeriodCounts.night).toBe(30)
      const ratingCount =
        s.ratingDistribution['1'] +
        s.ratingDistribution['2'] +
        s.ratingDistribution['3'] +
        s.ratingDistribution['4'] +
        s.ratingDistribution['5']
      expect(ratingCount).toBe(30)
      expect(s.observationTagCounts).toEqual({
        'Well-lit': 12,
        'High foot traffic': 10,
        'Businesses open': 8,
        'Poor lighting': 6,
        Isolated: 4,
        'Road blocked': 2,
      })
    })
  })

  describe('Static security & cleanup invariants', () => {
    const geminiSrc = fs.readFileSync(
      path.resolve(__dirname, '../services/gemini.service.ts'),
      'utf8',
    )
    const dashboardSrc = fs.readFileSync(
      path.resolve(__dirname, '../pages/dashboard/DashboardHomePage.tsx'),
      'utf8',
    )
    const devToolsSrc = fs.readFileSync(
      path.resolve(__dirname, '../pages/dashboard/DevToolsPage.tsx'),
      'utf8',
    )
    const aiInsightsSrc = fs.readFileSync(
      path.resolve(__dirname, '../pages/dashboard/AiInsightsPage.tsx'),
      'utf8',
    )

    it('removes temporary AppCheckVerifierPanel and excludes GeminiDiagnosticsPanel from prod builds', () => {
      expect(
        fs.existsSync(path.resolve(__dirname, '../components/dev/AppCheckVerifierPanel.tsx')),
      ).toBe(false)
      expect(dashboardSrc).not.toContain('AppCheckVerifierPanel')
      expect(devToolsSrc).toContain('const DevGeminiDiagnosticsPanel = import.meta.env.DEV')
      expect(devToolsSrc).toContain('import.meta.env.DEV && DevGeminiDiagnosticsPanel')
    })

    it('never references GEMINI_API_KEY / VITE_GEMINI_API_KEY or logs prompts/tokens', () => {
      expect(geminiSrc).not.toContain('VITE_GEMINI')
      expect(geminiSrc).not.toContain('GEMINI_API_KEY')
      expect(geminiSrc).not.toContain('generativelanguage.googleapis.com')
      expect(geminiSrc).not.toMatch(/console\.(log|info|warn|error)/)
      expect(geminiSrc).not.toContain('localStorage')
      expect(geminiSrc).not.toContain('sessionStorage')
    })

    it('does not auto-call Gemini on AiInsightsPage mount or falsely label deterministic summaries', () => {
      expect(aiInsightsSrc).not.toContain('gemini-1.5-flash')
      expect(aiInsightsSrc).not.toContain('useEffect(')
    })
  })
})
