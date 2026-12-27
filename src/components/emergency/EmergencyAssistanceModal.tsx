/**
 * Awarely — "I Feel Unsafe" Emergency Assistance Panel
 *
 * Stress-friendly, accessible, Spark-compatible emergency assistance dialog.
 * - Distinct rose/red emergency actions independent of chosen color palette.
 * - Zero fake delivery claims; user confirms sending inside WhatsApp / SMS / Dialer.
 * - Location sharing is OFF by default, uses explicit one-shot geolocation +
 *   Geoapify locality-only resolution (never continuous tracking, never raw GPS
 *   coordinates in message, never searched area or dev simulation coords).
 * - Keyboard accessible (Escape closes), generous touch targets, mobile friendly.
 */

import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  MapPin,
  MessageSquare,
  PhoneCall,
  Send,
  Share2,
  ShieldAlert,
  Volume2,
  VolumeX,
  X,
  Loader2,
} from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useEmergencyAssistance } from '@/contexts/EmergencyAssistanceContext'
import {
  CHECKIN_PRESET_MINUTES,
  useSafetyCheckIn,
} from '@/contexts/SafetyCheckInContext'
import { firestoreService } from '@/services/firestore.service'
import { geoapifyService } from '@/services/geoapify.service'
import { sirenService } from '@/services/siren.service'
import {
  EMERGENCY_STATUS_MESSAGES,
  buildEmergencyMessage,
  buildSmsUri,
  buildTelUri,
  buildWhatsAppUri,
  copyEmergencyMessage,
  isIosUserAgent,
  shareEmergencyMessage,
} from '@/utils/emergency-assistance'
import type { TrustedContact } from '@/types/user'

export function EmergencyAssistanceModal() {
  const { user, userProfile } = useAuth()
  const { isOpen, simulation, closeEmergencyPanel } = useEmergencyAssistance()
  const { startCheckIn } = useSafetyCheckIn()

  const isSimulation = Boolean(import.meta.env.DEV && simulation)

  const [contacts, setContacts] = useState<TrustedContact[]>([])
  const [contactsLoading, setContactsLoading] = useState(false)
  const [contactsError, setContactsError] = useState<string | null>(null)
  const [selectedContactId, setSelectedContactId] = useState<string>('')

  const [includeDisplayName, setIncludeDisplayName] = useState(false)
  const [includeLocation, setIncludeLocation] = useState(false)
  const [includeLocalTime, setIncludeLocalTime] = useState(true)

  const [resolvedLocality, setResolvedLocality] = useState<{
    locality: string
    city: string
  } | null>(null)
  const [locating, setLocating] = useState(false)
  const [locationNotice, setLocationNotice] = useState<string | null>(null)

  const [customMessage, setCustomMessage] = useState('')
  const [messageEdited, setMessageEdited] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [statusTone, setStatusTone] = useState<'info' | 'warning' | 'success'>('info')
  const [sirenPlaying, setSirenPlaying] = useState(sirenService.isPlaying)
  const [showCheckInPicker, setShowCheckInPicker] = useState(false)
  const [selectedCheckInMin, setSelectedCheckInMin] = useState<number>(15)

  // Load real owner-only contacts when opened (never leaks across users or uses fake defaults)
  useEffect(() => {
    if (!isOpen) return

    setStatusMessage(null)
    setLocationNotice(null)
    setShowCheckInPicker(false)
    setMessageEdited(false)

    if (isSimulation && simulation) {
      const simContacts = simulation.syntheticContacts ?? []
      setContacts(simContacts)
      setSelectedContactId(simContacts[0]?.id ?? '')
      setContactsError(null)
      setContactsLoading(false)
      if (simulation.simulatedLocationDenied) {
        setIncludeLocation(false)
        setResolvedLocality(null)
        setLocationNotice('Simulated location permission denied. You can still share without location.')
      } else if (simulation.simulatedLocation) {
        setIncludeLocation(true)
        setResolvedLocality(simulation.simulatedLocation)
        setLocationNotice('Simulated locality loaded (demonstration data only).')
      } else {
        setIncludeLocation(false)
        setResolvedLocality(null)
      }
      return
    }

    setIncludeLocation(false)
    setResolvedLocality(null)

    if (!user) {
      setContacts([])
      setSelectedContactId('')
      setContactsError(null)
      return
    }

    let cancelled = false
    setContactsLoading(true)
    setContactsError(null)
    firestoreService
      .getTrustedContacts(user.uid)
      .then((list) => {
        if (cancelled) return
        setContacts(list)
        setSelectedContactId(list[0]?.id ?? '')
      })
      .catch(() => {
        if (cancelled) return
        setContacts([])
        setContactsError('Unable to load trusted contacts. You can still copy or share your message.')
      })
      .finally(() => {
        if (!cancelled) setContactsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [isOpen, isSimulation, simulation, user])

  // Keep siren status synchronized across pages
  useEffect(() => sirenService.subscribe(setSirenPlaying), [])

  // Keyboard Escape handler
  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeEmergencyPanel()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen, closeEmergencyPanel])

  const generatedMessage = useMemo(
    () =>
      buildEmergencyMessage({
        includeDisplayName,
        displayName: userProfile?.displayName || user?.displayName || null,
        includeLocation: includeLocation && Boolean(resolvedLocality),
        locality: resolvedLocality?.locality ?? null,
        city: resolvedLocality?.city ?? null,
        includeLocalTime,
      }),
    [includeDisplayName, includeLocation, includeLocalTime, resolvedLocality, user?.displayName, userProfile?.displayName],
  )

  const activeMessage = messageEdited ? customMessage : generatedMessage

  const selectedContact = contacts.find((c) => c.id === selectedContactId) ?? contacts[0] ?? null
  const activePhone = selectedContact?.phone || null

  const whatsappUri = activePhone ? buildWhatsAppUri(activePhone, activeMessage) : null
  const smsUri = activePhone ? buildSmsUri(activePhone, activeMessage, isIosUserAgent()) : null
  const telUri = activePhone ? buildTelUri(activePhone) : null

  if (!isOpen) return null

  function notify(msg: string, tone: 'info' | 'warning' | 'success' = 'info') {
    setStatusMessage(msg)
    setStatusTone(tone)
  }

  async function handleToggleLocation(checked: boolean) {
    if (!checked) {
      setIncludeLocation(false)
      setResolvedLocality(null)
      setLocationNotice('Location removed from emergency message.')
      return
    }

    if (isSimulation) {
      if (simulation?.simulatedLocationDenied) {
        setIncludeLocation(false)
        setLocationNotice('Simulated location permission denied. Sharing remains available without location.')
      } else {
        setIncludeLocation(true)
        setResolvedLocality(
          simulation?.simulatedLocation ?? { locality: 'Sample District', city: 'Sample City' },
        )
        setLocationNotice('Simulated approximate locality attached (demonstration data).')
      }
      return
    }

    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setIncludeLocation(false)
      setLocationNotice('Location is unavailable in this browser. You can still share without location.')
      return
    }

    setLocating(true)
    setLocationNotice('Checking approximate locality (one-shot, no tracking)...')

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          // Privacy rounding before external reverse geocoding (3 decimals ~110m)
          const roundedLat = Math.round(pos.coords.latitude * 1000) / 1000
          const roundedLng = Math.round(pos.coords.longitude * 1000) / 1000
          const geo = await geoapifyService.reverseGeocode(roundedLat, roundedLng)
          const locality =
            geo?.resolvedLocality ||
            geo?.containingAreaHint ||
            (!geo?.isEstablishment ? geo?.mainText || '' : '')
          const city = geo?.secondaryText ? geo.secondaryText.split(',')[0]?.trim() || '' : ''

          if (geo && (locality || city)) {
            setResolvedLocality({
              locality: locality || city,
              city,
            })
            setIncludeLocation(true)
            setLocationNotice('Approximate locality attached. No exact GPS coordinates are shared.')
          } else {
            setIncludeLocation(false)
            setResolvedLocality(null)
            setLocationNotice(
              'Could not reliably resolve your locality. You can still share without location.',
            )
          }
        } catch {
          setIncludeLocation(false)
          setResolvedLocality(null)
          setLocationNotice(
            'Locality lookup failed. You can still share your emergency message without location.',
          )
        } finally {
          setLocating(false)
        }
      },
      () => {
        setLocating(false)
        setIncludeLocation(false)
        setResolvedLocality(null)
        setLocationNotice(
          'Location permission denied or unavailable. You can still share your message without location.',
        )
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    )
  }

  function handleAlertTrustedContact() {
    if (!selectedContact) {
      notify(
        'No trusted contact saved yet. Add a contact in Safety Circle or copy/share your message directly.',
        'warning',
      )
      return
    }
    notify(
      `${EMERGENCY_STATUS_MESSAGES.prepared} Choose WhatsApp, SMS, or Call below to reach ${selectedContact.name}.`,
      'info',
    )
  }

  async function handleCopy() {
    const res = await copyEmergencyMessage(activeMessage)
    notify(res.message, res.status === 'copied' ? 'success' : 'warning')
  }

  async function handleNativeShare() {
    if (isSimulation) {
      notify('SIMULATION: Native share interface would open here. No real share sent.', 'info')
      return
    }
    const res = await shareEmergencyMessage(activeMessage)
    notify(
      res.message,
      res.status === 'shared' ? 'success' : res.status === 'cancelled' ? 'info' : 'warning',
    )
  }

  function handleExternalAction(
    kind: 'whatsapp' | 'sms' | 'call',
    uri: string | null,
  ) {
    if (isSimulation) {
      notify(
        `SIMULATION: ${kind.toUpperCase()} handoff suppressed. No external app opened or message sent.`,
        'info',
      )
      return
    }
    if (!uri) {
      notify(
        `${EMERGENCY_STATUS_MESSAGES.unavailable} Please save a valid international phone number or copy the message below.`,
        'warning',
      )
      return
    }
    notify(EMERGENCY_STATUS_MESSAGES[kind], 'info')
    if (kind === 'whatsapp') {
      window.open(uri, '_blank', 'noopener,noreferrer')
    } else {
      window.location.href = uri
    }
  }

  async function handleToggleSiren() {
    await sirenService.toggle()
  }

  function handleStartCheckIn() {
    startCheckIn(selectedCheckInMin)
    setShowCheckInPicker(false)
    notify(
      `Foreground safety check-in started (${selectedCheckInMin} min). Keep Awarely open for the reminder.`,
      'success',
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="emergency-panel-title"
      onClick={closeEmergencyPanel}
    >
      <div
        className="w-full sm:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border-2 border-rose-500/60 bg-[var(--surface)] text-[var(--foreground)] shadow-2xl p-5 sm:p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-rose-500/30 pb-3.5">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 rounded-full bg-rose-600 px-3 py-0.5 text-[11px] font-bold text-white uppercase tracking-wider">
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>{isSimulation ? 'Emergency Assistance (SIMULATION)' : 'Emergency Assistance'}</span>
            </div>
            <h2 id="emergency-panel-title" className="text-xl font-extrabold text-[var(--foreground)]">
              I Feel Unsafe
            </h2>
            <p className="text-xs text-[var(--foreground-muted)]">
              Every message or call requires your confirmation in your messaging or phone app. Awarely never claims unverified delivery.
            </p>
          </div>
          <button
            type="button"
            onClick={closeEmergencyPanel}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--foreground)] hover:border-rose-500 transition"
            aria-label="Close emergency assistance panel"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Simulation Banner */}
        {isSimulation && (
          <div className="rounded-xl border border-amber-500/50 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
            Simulation mode active — synthetic contacts only. External apps, calls, and messages are suppressed.
          </div>
        )}

        {/* Trusted Contact Selector */}
        <div className="space-y-1.5">
          <label
            htmlFor="emergency-contact-select"
            className="text-xs font-bold text-[var(--foreground)]"
          >
            Selected Trusted Contact
          </label>
          {contactsLoading ? (
            <p className="text-xs text-[var(--foreground-muted)]">Loading saved contacts...</p>
          ) : contacts.length > 0 ? (
            <select
              id="emergency-contact-select"
              value={selectedContactId}
              onChange={(e) => setSelectedContactId(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2.5 text-sm font-medium text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-rose-500"
            >
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.phone || c.email || 'No phone'})
                </option>
              ))}
            </select>
          ) : (
            <p className="text-xs text-[var(--foreground-muted)] rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3">
              {contactsError ||
                'No trusted contacts saved yet. You can still copy or share the emergency message below, or call local emergency services.'}
            </p>
          )}
        </div>

        {/* Optional Message Privacy Toggles */}
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3.5 space-y-2.5 text-xs">
          <span className="font-bold text-[var(--foreground)] block">
            Optional Message Details (off unless checked)
          </span>

          <label className="flex items-center gap-2.5 cursor-pointer min-h-[28px]">
            <input
              type="checkbox"
              checked={includeDisplayName}
              onChange={(e) => {
                setMessageEdited(false)
                setIncludeDisplayName(e.target.checked)
              }}
              className="h-4 w-4 accent-rose-600"
            />
            <span>Include my display name</span>
          </label>

          <label className="flex items-center gap-2.5 cursor-pointer min-h-[28px]">
            <input
              type="checkbox"
              checked={includeLocalTime}
              onChange={(e) => {
                setMessageEdited(false)
                setIncludeLocalTime(e.target.checked)
              }}
              className="h-4 w-4 accent-rose-600"
            />
            <span>Include current local time</span>
          </label>

          <label className="flex items-center gap-2.5 cursor-pointer min-h-[28px]">
            <input
              type="checkbox"
              checked={includeLocation}
              disabled={locating}
              onChange={(e) => {
                setMessageEdited(false)
                handleToggleLocation(e.target.checked)
              }}
              className="h-4 w-4 accent-rose-600"
            />
            <span className="flex items-center gap-1.5">
              {locating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MapPin className="h-3.5 w-3.5 text-rose-500" />}
              Include approximate locality &amp; city (no exact GPS coordinates)
            </span>
          </label>

          {locationNotice && (
            <p className="text-[11px] text-[var(--foreground-muted)] pl-6">{locationNotice}</p>
          )}
        </div>

        {/* Editable Emergency Message Preview */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="emergency-message-editor"
              className="text-xs font-bold text-[var(--foreground)]"
            >
              Editable Emergency Message
            </label>
            {messageEdited && (
              <button
                type="button"
                onClick={() => setMessageEdited(false)}
                className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 underline"
              >
                Reset message
              </button>
            )}
          </div>
          <textarea
            id="emergency-message-editor"
            rows={4}
            value={activeMessage}
            onChange={(e) => {
              setMessageEdited(true)
              setCustomMessage(e.target.value)
            }}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-xs sm:text-sm text-[var(--foreground)] leading-relaxed focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>

        {/* 7 Primary Emergency Actions */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={handleAlertTrustedContact}
            className="min-h-[44px] flex items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-rose-700 transition"
          >
            <Send className="h-4 w-4 shrink-0" />
            <span>Alert Trusted Contact</span>
          </button>

          <button
            type="button"
            onClick={() => handleExternalAction('whatsapp', whatsappUri)}
            className="min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-emerald-600/50 bg-emerald-600/15 px-4 py-2.5 text-xs font-bold text-emerald-800 dark:text-emerald-200 hover:bg-emerald-600/25 transition"
          >
            <MessageSquare className="h-4 w-4 shrink-0" />
            <span>Share through WhatsApp</span>
          </button>

          <button
            type="button"
            onClick={() => handleExternalAction('sms', smsUri)}
            className="min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-sky-600/50 bg-sky-600/15 px-4 py-2.5 text-xs font-bold text-sky-800 dark:text-sky-200 hover:bg-sky-600/25 transition"
          >
            <MessageSquare className="h-4 w-4 shrink-0" />
            <span>Share through SMS</span>
          </button>

          <button
            type="button"
            onClick={() => handleExternalAction('call', telUri)}
            className="min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-rose-600/50 bg-rose-600/15 px-4 py-2.5 text-xs font-bold text-rose-800 dark:text-rose-200 hover:bg-rose-600/25 transition"
          >
            <PhoneCall className="h-4 w-4 shrink-0" />
            <span>Call Trusted Contact</span>
          </button>

          <button
            type="button"
            onClick={handleToggleSiren}
            className={`min-h-[44px] flex items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold transition ${
              sirenPlaying
                ? 'bg-rose-600 border-rose-400 text-white animate-pulse'
                : 'border-amber-600/50 bg-amber-500/15 text-amber-800 dark:text-amber-200 hover:bg-amber-500/25'
            }`}
          >
            {sirenPlaying ? <VolumeX className="h-4 w-4 shrink-0" /> : <Volume2 className="h-4 w-4 shrink-0" />}
            <span>{sirenPlaying ? 'Stop Emergency Siren' : 'Activate Emergency Siren'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopy}
            className="min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-xs font-bold text-[var(--foreground)] hover:border-rose-500/50 transition"
          >
            <Copy className="h-4 w-4 shrink-0" />
            <span>Copy Emergency Message</span>
          </button>

          <button
            type="button"
            onClick={() => setShowCheckInPicker((prev) => !prev)}
            className="min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-xs font-bold text-[var(--foreground)] hover:border-teal-500/50 transition"
          >
            <Clock className="h-4 w-4 shrink-0" />
            <span>Start Safety Check-In</span>
          </button>

          <button
            type="button"
            onClick={handleNativeShare}
            className="min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-xs font-bold text-[var(--foreground)] hover:border-indigo-500/50 transition"
          >
            <Share2 className="h-4 w-4 shrink-0" />
            <span>Native Share</span>
          </button>
        </div>

        {/* Inline Safety Check-In Duration Picker */}
        {showCheckInPicker && (
          <div className="rounded-2xl border border-teal-500/40 bg-teal-500/10 p-3.5 space-y-2.5">
            <p className="text-xs font-semibold text-[var(--foreground)]">
              Choose foreground check-in timer (keep app open):
            </p>
            <div className="flex flex-wrap gap-2">
              {CHECKIN_PRESET_MINUTES.map((min) => (
                <button
                  key={min}
                  type="button"
                  onClick={() => setSelectedCheckInMin(min)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold border transition ${
                    selectedCheckInMin === min
                      ? 'bg-teal-600 text-white border-teal-500'
                      : 'bg-[var(--surface)] text-[var(--foreground)] border-[var(--border)]'
                  }`}
                >
                  {min} min
                </button>
              ))}
              <button
                type="button"
                onClick={handleStartCheckIn}
                className="ml-auto rounded-lg bg-teal-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-teal-700"
              >
                Start Timer
              </button>
            </div>
          </div>
        )}

        {/* Truthful Handoff Status Notice */}
        {statusMessage && (
          <div
            role="status"
            className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
              statusTone === 'success'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                : statusTone === 'warning'
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                : 'border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-200'
            }`}
          >
            {statusTone === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <span>{statusMessage}</span>
          </div>
        )}

        <p className="text-[11px] text-[var(--foreground-muted)] leading-relaxed">
          WhatsApp and SMS handoffs complete in their respective apps (carrier charges may apply for SMS). Desktop browsers without a dialer may not support calling links. If in immediate physical danger, contact local emergency services directly.
        </p>
      </div>
    </div>
  )
}
