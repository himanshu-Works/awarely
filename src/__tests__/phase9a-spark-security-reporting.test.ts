import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Timestamp } from 'firebase/firestore'
import { calculateAreaSafetyScore } from '@/utils/scoring'
import { feedbackService } from '@/services/feedback.service'
import { firestoreService } from '@/services/firestore.service'
import { scoringService } from '@/services/scoring.service'
import { authService } from '@/services/auth.service'
import { adminService } from '@/services/admin.service'
import type { Report } from '@/types/report'

const RULES_PATH = resolve(process.cwd(), 'firestore.rules')
const FUNCTIONS_PATH = resolve(process.cwd(), 'functions/src/index.ts')

function makeReport(overrides: Partial<Report>): Report {
  return {
    id: `rep-${Math.random().toString(36).slice(2, 8)}`,
    areaId: 'area-in-delhi-cp',
    rating: 4,
    timeContext: 'day',
    tags: ['Well-lit'],
    note: null,
    isAnonymous: true,
    moderationStatus: 'approved',
    weight: 1.0,
    platform: 'web',
    createdAt: Timestamp.now(),
    source: 'community',
    ...overrides,
  }
}

describe('Phase 9A — Spark-Compatible Security, Reporting & Moderation Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  describe('1. Authorization Hardening (Static + Service Contracts)', () => {
    it('removes email-substring and domain-based self-promotion from functions/src/index.ts', () => {
      const source = readFileSync(FUNCTIONS_PATH, 'utf-8')
      expect(source).not.toContain("callerEmail.includes('dev')")
      expect(source).not.toContain("callerEmail.includes('admin')")
      expect(source).not.toContain("@awarely.test")
      expect(source).not.toContain("isSelfPromotion")
      expect(source).toContain("request.auth.token.role === 'admin'")
    })

    it('enforces trusted custom claims strictly in firestore.rules (no Firestore doc privilege elevation)', () => {
      const rules = readFileSync(RULES_PATH, 'utf-8')
      expect(rules).toContain("request.auth.token.role == 'admin'")
      expect(rules).toContain("request.auth.token.role == 'dev'")
      expect(rules).not.toContain("get(/databases/$(database)/documents/users/$(request.auth.uid)).data.role == 'admin'")
      expect(rules).toContain("request.auth.token.firebase.sign_in_provider != 'anonymous'")
    })

    it('forces self-registration to standard user role and never elevates based on email text', async () => {
      const cred = await authService.registerWithEmail('admin-dev@example.com', 'password123', 'New User', 'admin')
      const profile = await authService.getCurrentUserProfile(cred.user.uid)
      expect(profile?.role).toBe('user')

      const signedIn = await authService.signInWithEmail('superadmin@awarely.test', 'password123')
      const signedInProfile = await authService.getCurrentUserProfile(signedIn.user.uid)
      expect(signedInProfile?.role).toBe('user')
    })

    it('forbids ordinary users from updating/deleting reports or writing areas in firestore.rules', () => {
      const rules = readFileSync(RULES_PATH, 'utf-8')
      expect(rules).toMatch(/match \/areas\/\{areaId\}[\s\S]*allow create, update, delete: if isAdmin\(\);/)
      expect(rules).toMatch(/match \/reports\/\{reportId\}[\s\S]*allow update: if isAdmin\(\)/)
      expect(rules).toMatch(/match \/reports\/\{reportId\}[\s\S]*allow delete: if isAdmin\(\);/)
      expect(rules).toMatch(/match \/adminAuditLogs\/\{logId\}[\s\S]*allow read, write: if isAdmin\(\);/)
    })
  })

  describe('2. Firestore Rules Report Validation & Privacy Contracts', () => {
    it('enforces strict field allowlist, ownership, pending status, server time, and no base64/GPS fields', () => {
      const rules = readFileSync(RULES_PATH, 'utf-8')
      expect(rules).toContain('data.keys().hasOnly([')
      expect(rules).toContain("data.areaId.matches('^area-[a-z0-9-]+$')")
      expect(rules).toContain('data.reporterUid == request.auth.uid')
      expect(rules).toContain("data.timeContext in ['day', 'evening', 'night']")
      expect(rules).toContain("data.moderationStatus == 'pending'")
      expect(rules).toContain('data.weight == 1.0')
      expect(rules).toContain('data.createdAt == request.time')
      expect(rules).toContain('tags.toSet().size() == tags.size()')
      expect(rules).toContain("reportId.matches('^r_[a-f0-9]{16,64}$')")
      expect(rules).toContain('resource.data.reporterUid != request.auth.uid')
      expect(rules).toContain("(!('photoUrl' in data) || data.photoUrl == null)")
      expect(rules).toContain("'exactCoordinates'")
      expect(rules).toContain("'gpsTrail'")
    })

    it('restricts private reports strictly to owner or admin and public reads to sanitized publicReports', () => {
      const rules = readFileSync(RULES_PATH, 'utf-8')
      expect(rules).toMatch(/match \/reports\/\{reportId\}[\s\S]*allow read: if \(isAuthenticated\(\) && resource\.data\.reporterUid == request\.auth\.uid\) \|\|\s*isAdmin\(\);/)
      expect(rules).toMatch(/match \/publicReports\/\{reportId\}[\s\S]*allow read: if resource == null \|\| resource\.data\.moderationStatus == 'approved';/)
      expect(rules).toContain('existsAfter(/databases/$(database)/documents/publicReports/$(reportId))')
      expect(rules).toContain('getAfter(/databases/$(database)/documents/reports/$(reportId))')
    })

    it('blocks pending report counting in onReportCreated Cloud Function', () => {
      const source = readFileSync(FUNCTIONS_PATH, 'utf-8')
      expect(source).toContain("if (report.moderationStatus !== 'approved' || report.isDemo === true)")
    })
  })

  describe('3. Client Report Validation & Spark Photo Guard', () => {
    it('rejects invalid areaId, out-of-range rating, invalid timeContext, invalid tags, and note > 280 chars', () => {
      expect(
        feedbackService.validate({
          areaId: 'invalid_area',
          rating: 3,
          timeContext: 'day',
          tags: ['Well-lit'],
        }).isValid,
      ).toBe(false)

      expect(
        feedbackService.validate({
          areaId: 'area-in-delhi-cp',
          rating: 6,
          timeContext: 'day',
          tags: ['Well-lit'],
        }).isValid,
      ).toBe(false)

      expect(
        feedbackService.validate({
          areaId: 'area-in-delhi-cp',
          rating: 3,
          timeContext: 'midnight' as any,
          tags: ['Well-lit'],
        }).isValid,
      ).toBe(false)

      expect(
        feedbackService.validate({
          areaId: 'area-in-delhi-cp',
          rating: 3,
          timeContext: 'day',
          tags: ['Injected fake tag'],
        }).isValid,
      ).toBe(false)

      expect(
        feedbackService.validate({
          areaId: 'area-in-delhi-cp',
          rating: 3,
          timeContext: 'day',
          tags: ['Well-lit'],
          note: 'a'.repeat(281),
        }).isValid,
      ).toBe(false)
    })

    it('rejects photoFile, base64 data URLs, and temporary blob URLs under Spark', () => {
      const fileResult = feedbackService.validate({
        areaId: 'area-in-delhi-cp',
        rating: 4,
        timeContext: 'day',
        tags: ['Well-lit'],
        photoFile: new File(['bytes'], 'test.jpg', { type: 'image/jpeg' }),
      })
      expect(fileResult.isValid).toBe(false)
      expect(fileResult.errors.photo).toMatch(/Spark/i)

      expect(
        feedbackService.validate({
          areaId: 'area-in-delhi-cp',
          rating: 4,
          timeContext: 'day',
          tags: ['Well-lit'],
          photoUrl: 'data:image/jpeg;base64,abc123',
        }).isValid,
      ).toBe(false)

      expect(
        feedbackService.validate({
          areaId: 'area-in-delhi-cp',
          rating: 4,
          timeContext: 'day',
          tags: ['Well-lit'],
          photoUrl: 'blob:http://localhost:5173/1234',
        }).isValid,
      ).toBe(false)
    })
  })

  describe('4. Pending, Rejected & Demo Report Exclusion in Scoring', () => {
    it('strictly excludes pending, rejected, flagged, archived, and demo reports from public safety scores', () => {
      const now = Date.now()
      const mixedReports: Report[] = [
        makeReport({ rating: 5, moderationStatus: 'approved', createdAt: Timestamp.fromMillis(now) }),
        makeReport({ rating: 5, moderationStatus: 'approved', createdAt: Timestamp.fromMillis(now) }),
        // These MUST be completely ignored
        makeReport({ rating: 1, moderationStatus: 'pending', createdAt: Timestamp.fromMillis(now) }),
        makeReport({ rating: 1, moderationStatus: 'rejected', createdAt: Timestamp.fromMillis(now) }),
        makeReport({ rating: 1, moderationStatus: 'flagged', createdAt: Timestamp.fromMillis(now) }),
        makeReport({ rating: 1, moderationStatus: 'archived', createdAt: Timestamp.fromMillis(now) }),
        makeReport({ rating: 1, moderationStatus: 'approved', isDemo: true, createdAt: Timestamp.fromMillis(now) }),
      ]

      const result = calculateAreaSafetyScore(mixedReports, now)
      expect(result.reportCount).toBe(2)
      expect(result.overallScore).toBe(70) // (3*50 + 2*100) / 5 = 70.0
      expect(result.safetyState).toBe('generally-positive')
    })

    it('returns insufficient-data when only pending, rejected, or demo reports exist', () => {
      const reports: Report[] = [
        makeReport({ rating: 5, moderationStatus: 'pending' }),
        makeReport({ rating: 5, moderationStatus: 'rejected' }),
        makeReport({ rating: 5, moderationStatus: 'approved', isDemo: true }),
      ]

      const display = scoringService.computeDisplayMetrics(reports)
      expect(display.scoreResult.reportCount).toBe(0)
      expect(display.scoreResult.overallScore).toBeNull()
      expect(display.scoreResult.safetyState).toBe('insufficient-data')
      expect(display.awarenessLevel).toBe('unknown')
    })
  })

  describe('5. Write Error Propagation, Duplicate Guard & Privacy', () => {
    it('propagates Firestore write failures instead of silently returning success', async () => {
      vi.spyOn(firestoreService, 'submitReportDirectly').mockRejectedValueOnce(
        new Error('permission-denied: Missing or insufficient permissions.'),
      )

      await expect(
        feedbackService.submitReport(
          {
            areaId: 'area-in-fail-test',
            rating: 4,
            timeContext: 'evening',
            tags: ['Well-lit'],
            note: 'Good visibility',
            isAnonymous: true,
          },
          null,
        ),
      ).rejects.toThrow(/permission-denied/i)
    })

    it('does not modify public metrics on confirmed pending report submission', async () => {
      vi.spyOn(firestoreService, 'submitReportDirectly').mockResolvedValueOnce('rep-confirmed-1')

      const result = await feedbackService.submitReport(
        {
          areaId: 'area-in-pending-test',
          rating: 4,
          timeContext: 'day',
          tags: ['Well-lit', 'Crowded'],
          isAnonymous: true,
        },
        null,
      )

      expect(result.success).toBe(true)
      expect(result.syncState).toBe('submitted')
      expect(result.moderationStatus).toBe('pending')
      expect(result.recomputedMetrics).toBeNull()
    })

    it('prevents duplicate submissions for the same area, rating, time, and tags', async () => {
      vi.spyOn(firestoreService, 'submitReportDirectly').mockResolvedValue('rep-dup-1')
      const areaId = `area-in-dup-${Date.now()}`
      const payload = {
        areaId,
        rating: 3,
        timeContext: 'evening' as const,
        tags: ['Crowded'],
        isAnonymous: true,
      }

      // Mock localStorage in Node test env
      const store = new Map<string, string>()
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      })

      await feedbackService.submitReport(payload, null)
      await expect(feedbackService.submitReport(payload, null)).rejects.toThrow(/duplicate/i)
    })

    it('sanitizes reporter identities when preparing reports for admin review', () => {
      const report = makeReport({
        reporterUid: 'sensitive-user-uid-9999',
        reporterRef: undefined,
      })
      const sanitized = adminService.sanitizeReportForAdmin(report)
      expect(sanitized.reporterUid).toBeNull()
      expect(sanitized.reporterRef).toBe('usr-***9999')
    })
  })
})
