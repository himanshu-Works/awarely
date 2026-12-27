import { AlertTriangle, CheckCircle2, Clock, ShieldAlert } from 'lucide-react'
import {
  formatCountdown,
  useSafetyCheckIn,
} from '@/contexts/SafetyCheckInContext'
import { useEmergencyAssistance } from '@/contexts/EmergencyAssistanceContext'

/**
 * Persistent foreground safety check-in banner & "Are you okay?" prompt.
 * Never claims contacts were automatically notified.
 */
export function SafetyCheckInBanner() {
  const {
    status,
    durationLabel,
    remainingSeconds,
    isAcceleratedDemo,
    extendCheckIn,
    markSafe,
    cancelCheckIn,
  } = useSafetyCheckIn()
  const { openEmergencyPanel } = useEmergencyAssistance()

  if (status === 'idle') return null

  if (status === 'active') {
    return (
      <div
        role="status"
        className="w-full border-b border-teal-500/40 bg-teal-500/10 px-4 py-2 text-xs text-[var(--foreground)] flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2 font-semibold">
          <Clock className="h-4 w-4 text-teal-600 dark:text-teal-400 shrink-0" />
          <span>
            Check-in active ({durationLabel}):{' '}
            <strong className="font-mono">{formatCountdown(remainingSeconds)}</strong> remaining
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={markSafe}
            className="rounded-lg bg-teal-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-teal-700"
          >
            I am safe
          </button>
          <button
            type="button"
            onClick={() => openEmergencyPanel()}
            className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-700"
          >
            I need assistance
          </button>
          <button
            type="button"
            onClick={cancelCheckIn}
            className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] font-semibold hover:bg-[var(--surface-muted)]"
          >
            Cancel
          </button>
        </div>
      </div>
    )
  }

  // Expired ("Are you okay?") or Missed reminder
  const isMissed = status === 'missed'
  return (
    <div
      role="alert"
      className={`w-full border-b-2 px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3 ${
        isMissed
          ? 'border-rose-500 bg-rose-600/20 text-[var(--foreground)]'
          : 'border-amber-500 bg-amber-500/20 text-[var(--foreground)]'
      }`}
    >
      <div className="flex items-start gap-2.5">
        {isMissed ? (
          <ShieldAlert className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
        ) : (
          <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        )}
        <div>
          <strong className="text-sm font-extrabold block">
            {isMissed ? 'Missed Safety Check-In Reminder' : 'Are you okay?'}
            {isAcceleratedDemo ? ' (DEV DEMO)' : ''}
          </strong>
          <span className="text-[11px] text-[var(--foreground-secondary)]">
            No contacts have been automatically notified. Keep Awarely open — this foreground web timer cannot guarantee background escalation.
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={markSafe}
          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>Yes, I am safe.</span>
        </button>
        <button
          type="button"
          onClick={() => openEmergencyPanel()}
          className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700"
        >
          <ShieldAlert className="h-3.5 w-3.5" />
          <span>I need help.</span>
        </button>
        <button
          type="button"
          onClick={() => extendCheckIn(5)}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-bold text-[var(--foreground)] hover:bg-[var(--surface-muted)]"
        >
          Extend check-in (+5 min)
        </button>
      </div>
    </div>
  )
}
