/**
 * Awarely — Emergency Assistance Utilities (Spark / No-Cost Web Compatible)
 *
 * Pure helpers for:
 * - International E.164 phone validation & normalization
 * - Duplicate trusted contact detection
 * - Privacy-safe editable emergency message generation (NO raw GPS coords,
 *   NO exact addresses, NO routes, NO UIDs, NO other contacts' details)
 * - Genuine user-initiated WhatsApp, SMS, and tel: handoff URIs
 * - Safe clipboard copy and native Web Share wrappers
 * - Truthful status messages (never claims unverified delivery)
 */

import type { TrustedContact } from '@/types/user'

export interface CountryCodeOption {
  code: string
  label: string
}

export const COUNTRY_CALLING_CODES: CountryCodeOption[] = [
  { code: '+91', label: 'India (+91)' },
  { code: '+1', label: 'US / Canada (+1)' },
  { code: '+44', label: 'United Kingdom (+44)' },
  { code: '+61', label: 'Australia (+61)' },
  { code: '+65', label: 'Singapore (+65)' },
  { code: '+971', label: 'UAE (+971)' },
  { code: '+49', label: 'Germany (+49)' },
  { code: '+33', label: 'France (+33)' },
  { code: '+81', label: 'Japan (+81)' },
  { code: '+86', label: 'China (+86)' },
]

export const EMERGENCY_STATUS_MESSAGES = {
  prepared: 'Emergency message prepared.',
  whatsapp: 'Continue in WhatsApp to send your message.',
  sms: 'Continue in your messaging application. Carrier charges may apply.',
  call: 'Continue in your device dialer to place the call.',
  shared: 'Sharing interface opened.',
  copied: 'Message copied successfully.',
  cancelled: 'Sharing cancelled.',
  unavailable: 'Unable to open messaging application.',
  copyFailed: 'Could not copy automatically. Please select and copy the message below.',
} as const

export const DEFAULT_EMERGENCY_MESSAGE =
  'Hi, I am feeling uncomfortable and may need assistance.\nPlease contact me as soon as possible.\n\nShared through Awarely.'

/**
 * Normalizes a phone number into strict E.164 format (`+<country><subscriber>`).
 * Returns `null` if invalid. Never fabricates digits.
 */
export function normalizeInternationalPhone(
  rawPhone: string,
  defaultCountryCode: string = '+91',
): string | null {
  const trimmed = rawPhone.trim()
  if (!trimmed) return null

  // Reject alphabetic characters (other than optional leading/spaces/punctuation)
  if (/[a-zA-Z]/.test(trimmed)) return null

  const cleaned = trimmed.replace(/[\s\-().]/g, '')
  let candidate = cleaned

  if (cleaned.startsWith('00')) {
    candidate = `+${cleaned.slice(2)}`
  } else if (!cleaned.startsWith('+')) {
    const code = defaultCountryCode.startsWith('+')
      ? defaultCountryCode.replace(/[^\d+]/g, '')
      : `+${defaultCountryCode.replace(/\D/g, '')}`
    const localDigits = cleaned.replace(/^0+/, '')
    candidate = `${code}${localDigits}`
  }

  // E.164: '+' followed by 7 to 15 digits, first digit non-zero
  if (!/^\+[1-9]\d{6,14}$/.test(candidate)) {
    return null
  }

  return candidate
}

/**
 * Checks whether a candidate email or phone number duplicates an existing contact.
 */
export function isDuplicateTrustedContact(
  candidate: { email?: string | null; phone?: string | null },
  existing: TrustedContact[],
  editingContactId?: string | null,
): boolean {
  const candEmail = candidate.email?.trim().toLowerCase() || null
  const candPhone = candidate.phone ? normalizeInternationalPhone(candidate.phone) || candidate.phone.replace(/\D/g, '') : null

  return existing.some((c) => {
    if (editingContactId && c.id === editingContactId) return false
    if (candEmail && c.email && c.email.trim().toLowerCase() === candEmail) {
      return true
    }
    if (candPhone && c.phone) {
      const existingNorm = normalizeInternationalPhone(c.phone) || c.phone.replace(/\D/g, '')
      if (existingNorm === candPhone) return true
    }
    return false
  })
}

export interface EmergencyMessageOptions {
  includeDisplayName?: boolean
  displayName?: string | null
  includeLocation?: boolean
  locality?: string | null
  city?: string | null
  includeLocalTime?: boolean
  now?: Date
}

/**
 * Strips any accidental coordinate pairs or sensitive patterns from editable messages.
 */
export function sanitizeEmergencyLocationText(text: string): string {
  return text
    .replace(/-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/**
 * Generates a calm, editable emergency message strictly without raw GPS coords,
 * exact addresses, location history, routes, UIDs, or other contacts' details.
 */
export function buildEmergencyMessage(options: EmergencyMessageOptions = {}): string {
  const lines: string[] = [
    'Hi, I am feeling uncomfortable and may need assistance.',
    'Please contact me as soon as possible.',
  ]

  const extras: string[] = []

  if (options.includeDisplayName && options.displayName?.trim()) {
    extras.push(`From: ${options.displayName.trim().slice(0, 60)}`)
  }

  if (options.includeLocation) {
    const parts = [options.locality?.trim(), options.city?.trim()]
      .filter((p): p is string => Boolean(p))
      .map((p) => sanitizeEmergencyLocationText(p))
      .filter(Boolean)
    if (parts.length > 0) {
      extras.push(`Approximate area: ${parts.join(', ')}`)
    }
  }

  if (options.includeLocalTime) {
    const date = options.now ?? new Date()
    const timeLabel = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    extras.push(`Local time: ${timeLabel}`)
  }

  if (extras.length > 0) {
    lines.push('')
    lines.push(...extras)
  }

  lines.push('')
  lines.push('Shared through Awarely.')
  return lines.join('\n')
}

/**
 * Builds an official WhatsApp click-to-chat URI (`https://wa.me/<digits>?text=...`).
 * Returns `null` if the phone number is not valid E.164.
 */
export function buildWhatsAppUri(rawPhone: string, message: string): string | null {
  const normalized = normalizeInternationalPhone(rawPhone)
  if (!normalized) return null
  const digits = normalized.slice(1)
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`
}

/**
 * Builds a platform-compatible `sms:` URI.
 * Uses `&body=` on iOS/iPadOS and `?body=` on Android/standard platforms.
 * Returns `null` if the phone number is not valid E.164.
 */
export function buildSmsUri(
  rawPhone: string,
  message: string,
  isIos: boolean = false,
): string | null {
  const normalized = normalizeInternationalPhone(rawPhone)
  if (!normalized) return null
  const separator = isIos ? '&' : '?'
  return `sms:${normalized}${separator}body=${encodeURIComponent(message)}`
}

/**
 * Builds a `tel:` URI for user-initiated calling.
 * Returns `null` if the phone number is not valid E.164.
 */
export function buildTelUri(rawPhone: string): string | null {
  const normalized = normalizeInternationalPhone(rawPhone)
  if (!normalized) return null
  return `tel:${normalized}`
}

export function isIosUserAgent(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/i.test(navigator.userAgent || '')
}

/**
 * Safely copies text to the clipboard with honest success/failure status.
 */
export async function copyEmergencyMessage(
  text: string,
): Promise<{ status: 'copied' | 'failed'; message: string }> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text)
      return { status: 'copied', message: EMERGENCY_STATUS_MESSAGES.copied }
    }
    return { status: 'failed', message: EMERGENCY_STATUS_MESSAGES.copyFailed }
  } catch {
    return { status: 'failed', message: EMERGENCY_STATUS_MESSAGES.copyFailed }
  }
}

/**
 * Invokes the Web Share API (`navigator.share`) when supported.
 * Never claims message delivery — reports truthful handoff/cancel/unsupported states.
 */
export async function shareEmergencyMessage(
  text: string,
): Promise<{ status: 'shared' | 'cancelled' | 'unsupported' | 'failed'; message: string }> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return { status: 'unsupported', message: EMERGENCY_STATUS_MESSAGES.unavailable }
  }
  try {
    await navigator.share({
      title: 'Awarely Safety Assistance',
      text,
    })
    return { status: 'shared', message: EMERGENCY_STATUS_MESSAGES.shared }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { status: 'cancelled', message: EMERGENCY_STATUS_MESSAGES.cancelled }
    }
    return { status: 'failed', message: EMERGENCY_STATUS_MESSAGES.unavailable }
  }
}
