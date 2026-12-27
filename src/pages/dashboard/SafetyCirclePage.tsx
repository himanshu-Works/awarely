import { useEffect, useState } from 'react'
import {
  Users,
  UserPlus,
  Trash2,
  Edit2,
  Volume2,
  VolumeX,
  AlertTriangle,
  ShieldAlert,
  Clock,
  PhoneCall,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  Lock,
  Loader2,
  X,
} from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useEmergencyAssistance } from '@/contexts/EmergencyAssistanceContext'
import {
  CHECKIN_PRESET_MINUTES,
  formatCountdown,
  useSafetyCheckIn,
} from '@/contexts/SafetyCheckInContext'
import { sirenService } from '@/services/siren.service'
import {
  safetyCircleService,
  MAX_TRUSTED_CONTACTS,
} from '@/services/safety-circle.service'
import { firestoreService } from '@/services/firestore.service'
import {
  COUNTRY_CALLING_CODES,
  buildTelUri,
  normalizeInternationalPhone,
} from '@/utils/emergency-assistance'
import { Button } from '@/components/design-system/Button'
import { Input } from '@/components/design-system/Input'
import { Badge } from '@/components/design-system/Badge'
import { EmptyState } from '@/components/design-system/EmptyState'
import type { TrustedContact } from '@/types/user'

export function SafetyCirclePage() {
  const { user, isGuest, userProfile } = useAuth()
  const { openEmergencyPanel } = useEmergencyAssistance()
  const {
    status: checkInStatus,
    remainingSeconds,
    durationLabel,
    startCheckIn,
    markSafe,
    cancelCheckIn,
  } = useSafetyCheckIn()

  // Real owner-only contacts loaded strictly from Firestore (zero fake defaults, zero browser storage)
  const [contacts, setContacts] = useState<TrustedContact[]>([])
  const [contactsLoading, setContactsLoading] = useState(false)
  const [contactsError, setContactsError] = useState<string | null>(null)
  const [syncNotice, setSyncNotice] = useState<string | null>(null)

  const [isCirclePaused, setIsCirclePaused] = useState<boolean>(
    userProfile?.safetyCirclePaused ?? false,
  )
  const [pauseSaving, setPauseSaving] = useState(false)
  const [sirenPlaying, setSirenPlaying] = useState(sirenService.isPlaying)
  const [selectedCheckInMin, setSelectedCheckInMin] = useState<number>(15)

  // Contact modal (Add / Edit)
  const [showContactModal, setShowContactModal] = useState(false)
  const [editingContactId, setEditingContactId] = useState<string | null>(null)
  const [contactName, setContactName] = useState('')
  const [countryCode, setCountryCode] = useState('+91')
  const [contactPhone, setContactPhone] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [contactRelation, setContactRelation] = useState('')
  const [contactNotifyOnAlert, setContactNotifyOnAlert] = useState(true)
  const [contactConsent, setContactConsent] = useState(false)
  const [savingContact, setSavingContact] = useState(false)
  const [formErrors, setFormErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    setIsCirclePaused(userProfile?.safetyCirclePaused ?? false)
  }, [userProfile?.safetyCirclePaused])

  useEffect(() => sirenService.subscribe(setSirenPlaying), [])

  // Load owner-only trusted contacts from Firestore
  useEffect(() => {
    if (!user || isGuest) {
      setContacts([])
      setContactsError(null)
      return
    }

    let cancelled = false
    setContactsLoading(true)
    setContactsError(null)

    firestoreService
      .getTrustedContacts(user.uid)
      .then((data) => {
        if (!cancelled) setContacts(data)
      })
      .catch(() => {
        if (!cancelled) {
          setContacts([])
          setContactsError(
            'Unable to load trusted contacts from your account right now. Please try again.',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setContactsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [user, isGuest])

  function openAddModal() {
    setEditingContactId(null)
    setContactName('')
    setCountryCode('+91')
    setContactPhone('')
    setContactEmail('')
    setContactRelation('')
    setContactNotifyOnAlert(true)
    setContactConsent(false)
    setFormErrors({})
    setShowContactModal(true)
  }

  function openEditModal(contact: TrustedContact) {
    setEditingContactId(contact.id)
    setContactName(contact.name)
    const matchedCode = COUNTRY_CALLING_CODES.find((c) =>
      contact.phone?.startsWith(c.code),
    )
    if (matchedCode && contact.phone) {
      setCountryCode(matchedCode.code)
      setContactPhone(contact.phone.slice(matchedCode.code.length))
    } else {
      setCountryCode('+91')
      setContactPhone(contact.phone || '')
    }
    setContactEmail(contact.email || '')
    setContactRelation(contact.relationship || '')
    setContactNotifyOnAlert(contact.notifyOnAlert)
    setContactConsent(true)
    setFormErrors({})
    setShowContactModal(true)
  }

  async function handleSaveContact(e: React.FormEvent) {
    e.preventDefault()
    setSyncNotice(null)

    if (!user || isGuest) {
      setFormErrors({
        auth: 'Sign in with a full account to save trusted contacts securely to your private profile.',
      })
      return
    }

    const errors: Record<string, string> = {}

    let normalizedPhone: string | null = null
    if (contactPhone.trim()) {
      normalizedPhone = normalizeInternationalPhone(contactPhone, countryCode)
      if (!normalizedPhone) {
        errors.phone = 'Enter a valid international phone number (7–15 digits).'
      }
    }

    const trimmedEmail = contactEmail.trim() || null
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      errors.email = 'Enter a valid email address.'
    }

    if (!normalizedPhone && !trimmedEmail) {
      errors.phone = 'Provide a valid phone number (recommended for WhatsApp/SMS/calls) or email.'
    }

    if (!contactConsent) {
      errors.consent = 'Confirm you have consent to store this contact for emergency assistance.'
    }

    const serviceValidation = safetyCircleService.validateContactInput(
      {
        name: contactName,
        identifier: normalizedPhone || trimmedEmail || '',
        relationship: contactRelation.trim() || 'Trusted Contact',
        notifyOnAlert: contactNotifyOnAlert,
      },
      editingContactId ? Math.max(0, contacts.length - 1) : contacts.length,
      contacts,
      editingContactId,
    )

    const mergedErrors = { ...serviceValidation.errors, ...errors }
    if (Object.keys(mergedErrors).length > 0) {
      setFormErrors(mergedErrors)
      return
    }

    setSavingContact(true)
    try {
      const payload = {
        name: contactName.trim(),
        email: trimmedEmail,
        phone: normalizedPhone,
        relationship: contactRelation.trim() || 'Trusted Contact',
        notifyOnAlert: contactNotifyOnAlert,
      }

      if (editingContactId) {
        await firestoreService.updateTrustedContact(user.uid, editingContactId, payload)
        setContacts((prev) =>
          prev.map((c) => (c.id === editingContactId ? { ...c, ...payload } : c)),
        )
        setSyncNotice('Trusted contact updated and saved to your private account.')
      } else {
        const newId = await firestoreService.addTrustedContact(user.uid, payload)
        const refreshed = await firestoreService.getTrustedContacts(user.uid)
        setContacts(refreshed.length > 0 ? refreshed : [...contacts, { id: newId, ...payload, addedAt: { toDate: () => new Date() } as TrustedContact['addedAt'] }])
        setSyncNotice('Trusted contact saved to your private account.')
      }

      setShowContactModal(false)
      setFormErrors({})
    } catch {
      // Honest error reporting: NEVER claim success when Firestore write fails.
      setFormErrors({
        submit: 'Could not save trusted contact. Check your connection and try again.',
      })
    } finally {
      setSavingContact(false)
    }
  }

  async function handleRemoveContact(contactId: string) {
    if (!user || isGuest) return
    setSyncNotice(null)
    setContactsError(null)
    try {
      await firestoreService.removeTrustedContact(user.uid, contactId)
      setContacts((prev) => prev.filter((c) => c.id !== contactId))
      setSyncNotice('Trusted contact removed from your account.')
    } catch {
      setContactsError('Failed to remove contact from your account. Please try again.')
    }
  }

  async function handleTogglePause() {
    if (!user || isGuest) {
      setSyncNotice('Sign in with a full account to persist Safety Circle pause state.')
      return
    }
    const nextPaused = !isCirclePaused
    setPauseSaving(true)
    setContactsError(null)
    try {
      await firestoreService.setSafetyCirclePaused(user.uid, nextPaused)
      setIsCirclePaused(nextPaused)
      setSyncNotice(nextPaused ? 'Safety Circle paused.' : 'Safety Circle resumed.')
    } catch {
      setContactsError('Could not update Safety Circle pause state. Please try again.')
    } finally {
      setPauseSaving(false)
    }
  }

  async function handleToggleSiren() {
    await sirenService.toggle()
  }

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6 lg:p-8 space-y-6 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--foreground)] flex items-center gap-2.5">
            <Users className="h-6 w-6 text-[var(--primary)]" />
            <span>Trusted Safety Circle</span>
          </h1>
          <p className="text-sm text-[var(--foreground-secondary)]">
            Manage up to {MAX_TRUSTED_CONTACTS} private emergency contacts and user-initiated assistance handoffs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => openEmergencyPanel()}
            className="inline-flex items-center gap-2 rounded-xl bg-rose-600 border border-rose-500 px-4 py-2.5 text-xs font-bold text-white hover:bg-rose-700 transition shadow-md"
          >
            <ShieldAlert className="h-4 w-4" />
            <span>I Feel Unsafe</span>
          </button>

          <button
            type="button"
            onClick={handleToggleSiren}
            className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold transition ${
              sirenPlaying
                ? 'bg-rose-600 border-rose-400 text-white animate-pulse'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:border-rose-500/50'
            }`}
          >
            {sirenPlaying ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            <span>{sirenPlaying ? 'Stop Siren' : 'Emergency Siren'}</span>
          </button>
        </div>
      </div>

      {/* Notices */}
      {syncNotice && (
        <div
          role="status"
          className="rounded-xl border border-teal-500/40 bg-teal-500/10 px-4 py-2.5 text-xs font-semibold text-teal-800 dark:text-teal-200 flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{syncNotice}</span>
        </div>
      )}

      {contactsError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs font-semibold text-rose-800 dark:text-rose-200 flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{contactsError}</span>
        </div>
      )}

      {/* Privacy & Pause Controls */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 text-xs">
          <div className="flex items-center gap-2 font-bold text-[var(--foreground)]">
            <Lock className="h-4 w-4 text-teal-500" />
            <span>Private Owner-Only Storage &amp; Honest Delivery</span>
          </div>
          <p className="text-[var(--foreground-muted)] max-w-2xl">
            Trusted contacts are stored strictly under your private account (`users/&#123;uid&#125;/trustedContacts`) and never exposed publicly or cached in browser storage. Sharing opens WhatsApp, SMS, or your dialer — Awarely never sends messages automatically or claims unverified delivery.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          disabled={pauseSaving || !user || isGuest}
          onClick={handleTogglePause}
          leftIcon={
            isCirclePaused ? <PlayCircle className="h-4 w-4" /> : <PauseCircle className="h-4 w-4" />
          }
        >
          {isCirclePaused ? 'Resume Safety Circle' : 'Pause Safety Circle'}
        </Button>
      </div>

      {/* Trusted Contacts Section */}
      <section className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h2 className="text-lg font-bold text-[var(--foreground)]">
              Saved Trusted Contacts ({contacts.length}/{MAX_TRUSTED_CONTACTS})
            </h2>
            <p className="text-xs text-[var(--foreground-muted)]">
              Invitation acceptance tracking is not active on the no-cost Spark plan; contact status is saved for your direct handoff only.
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            disabled={contacts.length >= MAX_TRUSTED_CONTACTS || !user || isGuest}
            onClick={openAddModal}
            leftIcon={<UserPlus className="h-4 w-4" />}
          >
            Add Trusted Contact
          </Button>
        </div>

        {!user || isGuest ? (
          <EmptyState
            title="Sign in required for private trusted contacts"
            description="Sign in with a full account to securely store up to 3 trusted contacts. You can still use the 'I Feel Unsafe' panel to copy/share messages or sound the emergency siren right now."
          />
        ) : contactsLoading ? (
          <div className="flex items-center gap-2 text-xs text-[var(--foreground-muted)] py-6">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading your private trusted contacts...</span>
          </div>
        ) : contacts.length === 0 ? (
          <EmptyState
            title="No trusted contacts added yet"
            description="Add up to 3 contacts with international phone numbers to enable quick WhatsApp, SMS, and call handoffs."
            action={
              <Button variant="primary" size="sm" onClick={openAddModal} leftIcon={<UserPlus className="h-4 w-4" />}>
                Add First Contact
              </Button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {contacts.map((contact) => {
              const telUri = contact.phone ? buildTelUri(contact.phone) : null
              return (
                <div
                  key={contact.id}
                  className="rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-[var(--foreground)] truncate">
                        {contact.name}
                      </h3>
                      <p className="text-[11px] text-[var(--foreground-muted)]">
                        {contact.relationship || 'Trusted Contact'}
                      </p>
                    </div>
                    <Badge variant="default" size="sm">
                      Saved locally
                    </Badge>
                  </div>

                  <div className="text-xs text-[var(--foreground-secondary)] space-y-0.5 break-all">
                    {contact.phone && <p className="font-mono">{contact.phone}</p>}
                    {contact.email && <p>{contact.email}</p>}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--border)]">
                    {telUri && (
                      <a
                        href={telUri}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-500/20"
                      >
                        <PhoneCall className="h-3 w-3" />
                        <span>Call</span>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditModal(contact)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] font-semibold hover:bg-[var(--surface)]"
                    >
                      <Edit2 className="h-3 w-3" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveContact(contact.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-2.5 py-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 ml-auto"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Foreground Smart Safety Check-In Timer */}
      <section className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-[var(--foreground)] flex items-center gap-2">
              <Clock className="h-5 w-5 text-teal-500" />
              <span>Foreground Safety Check-In Timer</span>
            </h2>
            <p className="text-xs text-[var(--foreground-muted)]">
              This foreground web timer requires Awarely to remain open and cannot guarantee background operation or automatic escalation.
            </p>
          </div>
        </div>

        {checkInStatus === 'idle' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {CHECKIN_PRESET_MINUTES.map((min) => (
                <button
                  key={min}
                  type="button"
                  onClick={() => setSelectedCheckInMin(min)}
                  className={`rounded-xl px-4 py-2 text-xs font-bold border transition ${
                    selectedCheckInMin === min
                      ? 'bg-teal-600 text-white border-teal-500'
                      : 'bg-[var(--surface-muted)] text-[var(--foreground)] border-[var(--border)]'
                  }`}
                >
                  {min} minutes
                </button>
              ))}
            </div>
            <Button
              variant="primary"
              size="sm"
              onClick={() => startCheckIn(selectedCheckInMin)}
              leftIcon={<Clock className="h-4 w-4" />}
            >
              Start {selectedCheckInMin}-Minute Check-In
            </Button>
          </div>
        ) : (
          <div className="rounded-2xl border border-teal-500/40 bg-teal-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 text-xs">
              <p className="font-bold text-[var(--foreground)]">
                Status: {checkInStatus.toUpperCase()} ({durationLabel})
              </p>
              <p className="font-mono text-lg font-extrabold text-[var(--foreground)]">
                {formatCountdown(remainingSeconds)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={markSafe}>
                I am safe
              </Button>
              <button
                type="button"
                onClick={() => openEmergencyPanel()}
                className="rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-700"
              >
                I need assistance
              </button>
              <Button variant="outline" size="sm" onClick={cancelCheckIn}>
                Cancel check-in
              </Button>
            </div>
          </div>
        )}
      </section>

      {/* Add / Edit Contact Modal */}
      {showContactModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowContactModal(false)}
        >
          <form
            onSubmit={handleSaveContact}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[var(--foreground)]">
                {editingContactId ? 'Edit Trusted Contact' : 'Add Trusted Contact'}
              </h3>
              <button
                type="button"
                onClick={() => setShowContactModal(false)}
                className="rounded-full p-1.5 hover:bg-[var(--surface-muted)]"
                aria-label="Close contact dialog"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-[var(--foreground)]" htmlFor="tc-name">
                Contact name *
              </label>
              <Input
                id="tc-name"
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                placeholder="e.g. Priya Sharma"
              />
              {formErrors.name && <p className="text-[11px] text-rose-500">{formErrors.name}</p>}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[var(--foreground)]" htmlFor="tc-cc">
                  Code
                </label>
                <select
                  id="tc-cc"
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-2.5 text-xs text-[var(--foreground)]"
                >
                  {COUNTRY_CALLING_CODES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2 space-y-1">
                <label className="text-xs font-semibold text-[var(--foreground)]" htmlFor="tc-phone">
                  Phone number
                </label>
                <Input
                  id="tc-phone"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  placeholder="9876543210"
                />
              </div>
            </div>
            {formErrors.phone && <p className="text-[11px] text-rose-500">{formErrors.phone}</p>}

            <div className="space-y-1">
              <label className="text-xs font-semibold text-[var(--foreground)]" htmlFor="tc-email">
                Email (optional)
              </label>
              <Input
                id="tc-email"
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="contact@example.com"
              />
              {formErrors.email && <p className="text-[11px] text-rose-500">{formErrors.email}</p>}
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-[var(--foreground)]" htmlFor="tc-rel">
                Relationship (optional)
              </label>
              <Input
                id="tc-rel"
                value={contactRelation}
                onChange={(e) => setContactRelation(e.target.value)}
                placeholder="Family, Partner, Friend..."
              />
            </div>

            <label className="flex items-start gap-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={contactConsent}
                onChange={(e) => setContactConsent(e.target.checked)}
                className="h-4 w-4 mt-0.5 accent-teal-600"
              />
              <span className="text-[var(--foreground-secondary)]">
                I confirm I have permission to save this person&apos;s contact information solely inside my private Awarely account.
              </span>
            </label>
            {formErrors.consent && <p className="text-[11px] text-rose-500">{formErrors.consent}</p>}
            {formErrors.duplicate && <p className="text-[11px] text-rose-500">{formErrors.duplicate}</p>}
            {formErrors.limit && <p className="text-[11px] text-rose-500">{formErrors.limit}</p>}
            {formErrors.auth && <p className="text-[11px] text-rose-500">{formErrors.auth}</p>}
            {formErrors.submit && <p className="text-[11px] text-rose-500">{formErrors.submit}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" type="button" onClick={() => setShowContactModal(false)}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" type="submit" isLoading={savingContact}>
                {editingContactId ? 'Save Changes' : 'Save Contact'}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
