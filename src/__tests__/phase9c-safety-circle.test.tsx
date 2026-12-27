// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Timestamp } from 'firebase/firestore'
import fs from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_EMERGENCY_MESSAGE,
  EMERGENCY_STATUS_MESSAGES,
  buildEmergencyMessage,
  buildSmsUri,
  buildTelUri,
  buildWhatsAppUri,
  copyEmergencyMessage,
  isDuplicateTrustedContact,
  normalizeInternationalPhone,
  shareEmergencyMessage,
} from '@/utils/emergency-assistance'
import {
  SafetyCircleService,
  MAX_TRUSTED_CONTACTS,
} from '@/services/safety-circle.service'
import {
  SafetyCheckInProvider,
  formatCountdown,
  useSafetyCheckIn,
} from '@/contexts/SafetyCheckInContext'
import {
  DEVTOOLS_SYNTHETIC_AGGREGATE,
  validateGeminiSummaryOutput,
} from '@/services/gemini.service'
import type { TrustedContact } from '@/types/user'

function makeContact(overrides: Partial<TrustedContact> = {}): TrustedContact {
  return {
    id: 'c-1',
    name: 'Test Contact',
    email: null,
    phone: '+919876543210',
    relationship: 'Family',
    notifyOnAlert: true,
    addedAt: Timestamp.now(),
    ...overrides,
  }
}

function CheckInHarness() {
  const {
    status,
    remainingSeconds,
    startCheckIn,
    startAcceleratedDemoCheckIn,
    markSafe,
    simulateMissedCheckIn,
  } = useSafetyCheckIn()
  return (
    <div>
      <span data-testid="status">{status}</span>
      <span data-testid="remaining">{formatCountdown(remainingSeconds)}</span>
      <button onClick={() => startCheckIn(10)}>start-10m</button>
      <button onClick={() => startAcceleratedDemoCheckIn(3)}>start-3s</button>
      <button onClick={() => markSafe()}>safe</button>
      <button onClick={() => simulateMissedCheckIn()}>miss</button>
    </div>
  )
}

describe('Phase 9C: Trusted Safety Circle, Emergency Assistance & Gemini Refinement', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  describe('International phone validation & duplicate prevention', () => {
    it('normalizes valid international numbers into E.164 and rejects invalid strings', () => {
      expect(normalizeInternationalPhone('98765 43210', '+91')).toBe('+919876543210')
      expect(normalizeInternationalPhone('+1 (555) 234-5678')).toBe('+15552345678')
      expect(normalizeInternationalPhone('0044 7911 123456')).toBe('+447911123456')
      expect(normalizeInternationalPhone('abc-1234567')).toBeNull()
      expect(normalizeInternationalPhone('123')).toBeNull()
      expect(normalizeInternationalPhone('')).toBeNull()
    })

    it('detects duplicate contacts by normalized phone or lowercased email', () => {
      const existing = [
        makeContact({ id: 'c-1', phone: '+919876543210', email: 'priya@example.com' }),
      ]
      expect(isDuplicateTrustedContact({ phone: '98765 43210' }, existing)).toBe(true)
      expect(isDuplicateTrustedContact({ email: 'PRIYA@EXAMPLE.COM' }, existing)).toBe(true)
      expect(isDuplicateTrustedContact({ email: 'priya@example.com' }, existing, 'c-1')).toBe(false)
      expect(isDuplicateTrustedContact({ phone: '+919999988888' }, existing)).toBe(false)
    })

    it('enforces duplicate check and max 3-contact limit in SafetyCircleService', () => {
      const svc = new SafetyCircleService()
      const existing = [
        makeContact({ id: 'c-1', phone: '+919876543210' }),
        makeContact({ id: 'c-2', phone: '+919876543211' }),
        makeContact({ id: 'c-3', phone: '+919876543212' }),
      ]

      const dup = svc.validateContactInput(
        { name: 'Dup', identifier: '+919876543210', relationship: 'Friend' },
        1,
        existing,
      )
      expect(dup.valid).toBe(false)
      expect(dup.errors.duplicate).toBeDefined()

      const over = svc.validateContactInput(
        { name: 'Fourth', identifier: '+919876543299', relationship: 'Friend' },
        MAX_TRUSTED_CONTACTS,
      )
      expect(over.valid).toBe(false)
      expect(over.errors.limit).toBeDefined()
    })
  })

  describe('Emergency message generation & privacy guarantees', () => {
    it('builds default calm emergency message with zero location or identifiers', () => {
      const msg = buildEmergencyMessage()
      expect(msg).toBe(DEFAULT_EMERGENCY_MESSAGE)
      expect(msg).not.toMatch(/\d{2}\.\d{3,}/)
    })

    it('includes display name, locality/city, and local time ONLY when explicitly opted in', () => {
      const msg = buildEmergencyMessage({
        includeDisplayName: true,
        displayName: 'Aarav',
        includeLocation: true,
        locality: 'Hazratganj 26.8467, 80.9462',
        city: 'Lucknow',
        includeLocalTime: true,
        now: new Date('2026-12-27T18:30:00'),
      })
      expect(msg).toContain('From: Aarav')
      expect(msg).toContain('Hazratganj')
      expect(msg).toContain('Lucknow')
      expect(msg).toContain('Local time:')
      // Raw GPS coordinates stripped!
      expect(msg).not.toContain('26.8467')
      expect(msg).not.toContain('80.9462')
    })

    it('omits GPS coordinates from SafetyCircleService.formatContactMessage', () => {
      const svc = new SafetyCircleService()
      const text = svc.formatContactMessage({
        eventType: 'manual_unsafe',
        areaName: 'Hazratganj, Lucknow',
        userAlias: 'Test User',
        approximateLocation: { lat: 26.8467, lng: 80.9462 },
      })
      expect(text).toContain('Hazratganj, Lucknow')
      expect(text).not.toContain('26.8467')
      expect(text).not.toContain('80.9462')
    })
  })

  describe('WhatsApp, SMS, tel:, clipboard, and Web Share handoffs', () => {
    it('builds properly URL-encoded WhatsApp, SMS (Android/iOS), and tel URIs', () => {
      const msg = 'Hi! Need help & check-in.'
      expect(buildWhatsAppUri('+91 98765 43210', msg)).toBe(
        `https://wa.me/919876543210?text=${encodeURIComponent(msg)}`,
      )
      expect(buildSmsUri('+919876543210', msg, false)).toBe(
        `sms:+919876543210?body=${encodeURIComponent(msg)}`,
      )
      expect(buildSmsUri('+919876543210', msg, true)).toBe(
        `sms:+919876543210&body=${encodeURIComponent(msg)}`,
      )
      expect(buildTelUri('+91 98765 43210')).toBe('tel:+919876543210')

      expect(buildWhatsAppUri('bad-phone', msg)).toBeNull()
      expect(buildSmsUri('bad-phone', msg)).toBeNull()
      expect(buildTelUri('bad-phone')).toBeNull()
    })

    it('handles clipboard success and failure honestly', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: vi.fn().mockResolvedValue(undefined) },
      })
      expect(await copyEmergencyMessage('hello')).toEqual({
        status: 'copied',
        message: EMERGENCY_STATUS_MESSAGES.copied,
      })

      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) },
      })
      expect((await copyEmergencyMessage('hello')).status).toBe('failed')
    })

    it('handles native Web Share success, cancellation, and unsupported browsers', async () => {
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: vi.fn().mockResolvedValue(undefined),
      })
      expect(await shareEmergencyMessage('help')).toEqual({
        status: 'shared',
        message: EMERGENCY_STATUS_MESSAGES.shared,
      })

      const abortErr = new Error('Cancelled')
      abortErr.name = 'AbortError'
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: vi.fn().mockRejectedValue(abortErr),
      })
      expect(await shareEmergencyMessage('help')).toEqual({
        status: 'cancelled',
        message: EMERGENCY_STATUS_MESSAGES.cancelled,
      })

      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: undefined,
      })
      expect((await shareEmergencyMessage('help')).status).toBe('unsupported')
    })
  })

  describe('Foreground safety check-in timer & missed reminder', () => {
    it('tracks active countdown, expiry ("Are you okay?"), and missed state using absolute deadline', () => {
      vi.useFakeTimers()
      render(
        <SafetyCheckInProvider>
          <CheckInHarness />
        </SafetyCheckInProvider>,
      )

      expect(screen.getByTestId('status').textContent).toBe('idle')

      fireEvent.click(screen.getByText('start-3s'))
      expect(screen.getByTestId('status').textContent).toBe('active')
      expect(screen.getByTestId('remaining').textContent).toBe('00:03')

      act(() => {
        vi.advanceTimersByTime(4000)
      })
      expect(screen.getByTestId('status').textContent).toBe('expired')

      act(() => {
        vi.advanceTimersByTime(6000)
      })
      expect(screen.getByTestId('status').textContent).toBe('missed')

      fireEvent.click(screen.getByText('safe'))
      expect(screen.getByTestId('status').textContent).toBe('idle')
    })
  })

  describe('Gemini summary refinement & numeric grounding', () => {
    const baseValid = {
      executiveSummary:
        'Across 30 approved reports, daytime feedback (14 daytime reports) averages higher than night (6 night reports).',
      dayObservation: '14 daytime reports average 4.3/5 comfort.',
      eveningObservation: '10 evening reports average 3.7/5 comfort.',
      nightObservation: '6 night reports average 2.8/5 comfort.',
      freshnessNote: 'Based on approved reports from the last 24 hours.',
      uncertaintyNote: 'Perceived comfort reflects subjective community input.',
      referencedTags: ['Well-lit', 'Poor lighting'],
    }

    it('accepts accurately grounded period and tag counts', () => {
      const res = validateGeminiSummaryOutput(
        JSON.stringify({
          ...baseValid,
          executiveSummary:
            'Across 30 approved reports, recurring tags include Well-lit (12) and Poor lighting (6), with 14 daytime reports and 6 night reports.',
        }),
        DEVTOOLS_SYNTHETIC_AGGREGATE,
      )
      expect(res.valid).toBe(true)
    })

    it('rejects unsupported historical trend claims and fabricated period/tag counts', () => {
      expect(
        validateGeminiSummaryOutput(
          JSON.stringify({
            ...baseValid,
            executiveSummary: 'Safety in this area is improving and shows an upward trend.',
          }),
          DEVTOOLS_SYNTHETIC_AGGREGATE,
        ),
      ).toMatchObject({ valid: false, error: 'guardrail_rejected' })

      expect(
        validateGeminiSummaryOutput(
          JSON.stringify({
            ...baseValid,
            dayObservation: '99 daytime reports recorded.',
          }),
          DEVTOOLS_SYNTHETIC_AGGREGATE,
        ),
      ).toMatchObject({ valid: false, error: 'guardrail_rejected' })

      expect(
        validateGeminiSummaryOutput(
          JSON.stringify({
            ...baseValid,
            executiveSummary: 'Recurring observation: Well-lit (45).',
          }),
          DEVTOOLS_SYNTHETIC_AGGREGATE,
        ),
      ).toMatchObject({ valid: false, error: 'guardrail_rejected' })
    })
  })

  describe('Static truthfulness, privacy & production-exclusion invariants', () => {
    const circlePageSrc = fs.readFileSync(
      path.resolve(__dirname, '../pages/dashboard/SafetyCirclePage.tsx'),
      'utf8',
    )
    const devToolsSrc = fs.readFileSync(
      path.resolve(__dirname, '../pages/dashboard/DevToolsPage.tsx'),
      'utf8',
    )
    const modalSrc = fs.readFileSync(
      path.resolve(__dirname, '../components/emergency/EmergencyAssistanceModal.tsx'),
      'utf8',
    )

    it('removes hardcoded fake contacts and avoids localStorage contact persistence', () => {
      expect(circlePageSrc).not.toContain('Elena Rostova')
      expect(circlePageSrc).not.toContain('Marcus Vance')
      expect(circlePageSrc).not.toContain('localStorage')
    })

    it('never claims unverified delivery and excludes watchPosition / SafetyCircleDiagnosticsPanel in prod', () => {
      expect(modalSrc).not.toContain('Alert delivered successfully')
      expect(modalSrc).not.toContain('Contact notified successfully')
      expect(modalSrc).not.toContain('Message received successfully')
      expect(modalSrc).not.toContain('watchPosition')
      expect(devToolsSrc).toContain('const DevSafetyCircleDiagnosticsPanel = import.meta.env.DEV')
      expect(devToolsSrc).toContain('import.meta.env.DEV && DevSafetyCircleDiagnosticsPanel')
    })
  })
})
