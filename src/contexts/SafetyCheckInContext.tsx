import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

export const CHECKIN_PRESET_MINUTES = [5, 10, 15, 30, 60] as const
export type CheckInStatus = 'idle' | 'active' | 'expired' | 'missed'

export interface CheckInState {
  status: CheckInStatus
  deadlineMs: number | null
  durationLabel: string | null
  remainingSeconds: number
  isAcceleratedDemo: boolean
}

interface SafetyCheckInContextValue extends CheckInState {
  startCheckIn: (minutes: number) => void
  startAcceleratedDemoCheckIn: (seconds?: number) => void
  extendCheckIn: (minutes?: number) => void
  markSafe: () => void
  cancelCheckIn: () => void
  simulateMissedCheckIn: () => void
  resetDemoCheckIn: () => void
}

const MISSED_GRACE_MS = 60_000 // After 60s unanswered prompt in foreground, show missed reminder

const SafetyCheckInContext = createContext<SafetyCheckInContextValue | null>(null)

function computeRemainingSeconds(deadlineMs: number | null, nowMs: number = Date.now()): number {
  if (deadlineMs === null) return 0
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000))
}

export function SafetyCheckInProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<CheckInStatus>('idle')
  const [deadlineMs, setDeadlineMs] = useState<number | null>(null)
  const [durationLabel, setDurationLabel] = useState<string | null>(null)
  const [remainingSeconds, setRemainingSeconds] = useState(0)
  const [isAcceleratedDemo, setIsAcceleratedDemo] = useState(false)
  const expiredAtRef = useRef<number | null>(null)

  const syncFromDeadline = useCallback(() => {
    if (deadlineMs === null || status === 'idle') return
    const now = Date.now()
    const rem = computeRemainingSeconds(deadlineMs, now)
    setRemainingSeconds(rem)

    if (rem <= 0) {
      if (status === 'active') {
        expiredAtRef.current = expiredAtRef.current ?? now
        setStatus('expired')
      } else if (
        status === 'expired' &&
        expiredAtRef.current !== null &&
        now - expiredAtRef.current >= (isAcceleratedDemo ? 5_000 : MISSED_GRACE_MS)
      ) {
        setStatus('missed')
      }
    }
  }, [deadlineMs, isAcceleratedDemo, status])

  useEffect(() => {
    if (status === 'idle' || deadlineMs === null) return
    syncFromDeadline()

    const interval = setInterval(syncFromDeadline, 1000)
    const onVisibility = () => syncFromDeadline()
    const onFocus = () => syncFromDeadline()

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus)
    }

    return () => {
      clearInterval(interval)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus)
      }
    }
  }, [deadlineMs, status, syncFromDeadline])

  const startCheckIn = useCallback((minutes: number) => {
    const safeMinutes = Math.max(1, Math.min(180, Math.round(minutes)))
    const nextDeadline = Date.now() + safeMinutes * 60_000
    expiredAtRef.current = null
    setIsAcceleratedDemo(false)
    setDurationLabel(`${safeMinutes} min`)
    setDeadlineMs(nextDeadline)
    setRemainingSeconds(safeMinutes * 60)
    setStatus('active')
  }, [])

  const startAcceleratedDemoCheckIn = useCallback((seconds: number = 5) => {
    if (!import.meta.env.DEV) return
    const safeSeconds = Math.max(1, Math.min(30, Math.round(seconds)))
    const nextDeadline = Date.now() + safeSeconds * 1000
    expiredAtRef.current = null
    setIsAcceleratedDemo(true)
    setDurationLabel(`${safeSeconds}s (DEV DEMO)`)
    setDeadlineMs(nextDeadline)
    setRemainingSeconds(safeSeconds)
    setStatus('active')
  }, [])

  const extendCheckIn = useCallback((minutes: number = 5) => {
    const safeMinutes = Math.max(1, Math.round(minutes))
    const base = deadlineMs && deadlineMs > Date.now() ? deadlineMs : Date.now()
    const nextDeadline = base + safeMinutes * 60_000
    expiredAtRef.current = null
    setDeadlineMs(nextDeadline)
    setRemainingSeconds(computeRemainingSeconds(nextDeadline))
    setDurationLabel((prev) => prev || `${safeMinutes} min`)
    setStatus('active')
  }, [deadlineMs])

  const markSafe = useCallback(() => {
    expiredAtRef.current = null
    setStatus('idle')
    setDeadlineMs(null)
    setDurationLabel(null)
    setRemainingSeconds(0)
    setIsAcceleratedDemo(false)
  }, [])

  const cancelCheckIn = markSafe

  const simulateMissedCheckIn = useCallback(() => {
    if (!import.meta.env.DEV) return
    expiredAtRef.current = Date.now() - MISSED_GRACE_MS
    setIsAcceleratedDemo(true)
    setDurationLabel('DEV DEMO')
    setDeadlineMs(Date.now() - MISSED_GRACE_MS)
    setRemainingSeconds(0)
    setStatus('missed')
  }, [])

  const value = useMemo<SafetyCheckInContextValue>(
    () => ({
      status,
      deadlineMs,
      durationLabel,
      remainingSeconds,
      isAcceleratedDemo,
      startCheckIn,
      startAcceleratedDemoCheckIn,
      extendCheckIn,
      markSafe,
      cancelCheckIn,
      simulateMissedCheckIn,
      resetDemoCheckIn: markSafe,
    }),
    [
      status,
      deadlineMs,
      durationLabel,
      remainingSeconds,
      isAcceleratedDemo,
      startCheckIn,
      startAcceleratedDemoCheckIn,
      extendCheckIn,
      markSafe,
      cancelCheckIn,
      simulateMissedCheckIn,
    ],
  )

  return (
    <SafetyCheckInContext.Provider value={value}>
      {children}
    </SafetyCheckInContext.Provider>
  )
}

export function useSafetyCheckIn(): SafetyCheckInContextValue {
  const ctx = useContext(SafetyCheckInContext)
  if (!ctx) {
    throw new Error('useSafetyCheckIn must be used within SafetyCheckInProvider')
  }
  return ctx
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}
