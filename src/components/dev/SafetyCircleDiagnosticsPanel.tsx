/**
 * Development-Only Safety Circle Diagnostics Panel (inside authorized DevToolsPage)
 *
 * Security invariants:
 * - Lazy-loaded strictly behind `import.meta.env.DEV` in DevToolsPage.tsx so
 *   Vite/Rollup excludes this component from production bundles.
 * - Uses synthetic contacts exclusively.
 * - Never sends real messages, opens external apps, places calls, or writes to Firestore.
 */

import { useState } from 'react'
import { Clock, FlaskConical, RotateCcw, ShieldAlert } from 'lucide-react'
import { Timestamp } from 'firebase/firestore'
import { useEmergencyAssistance } from '@/contexts/EmergencyAssistanceContext'
import { useSafetyCheckIn } from '@/contexts/SafetyCheckInContext'
import { buildEmergencyMessage } from '@/utils/emergency-assistance'
import { Card } from '@/components/design-system/Card'
import { Button } from '@/components/design-system/Button'
import { Badge } from '@/components/design-system/Badge'
import type { TrustedContact } from '@/types/user'

const SYNTHETIC_CONTACTS: TrustedContact[] = [
  {
    id: 'sim-contact-1',
    name: 'Demo Contact A (Synthetic)',
    email: null,
    phone: '+919876500001',
    relationship: 'Demo Family',
    notifyOnAlert: true,
    addedAt: Timestamp.now(),
  },
  {
    id: 'sim-contact-2',
    name: 'Demo Contact B (Synthetic)',
    email: 'demo@example.invalid',
    phone: '+15550100002',
    relationship: 'Demo Companion',
    notifyOnAlert: true,
    addedAt: Timestamp.now(),
  },
]

export function SafetyCircleDiagnosticsPanel() {
  const { openEmergencyPanel, closeEmergencyPanel } = useEmergencyAssistance()
  const {
    startAcceleratedDemoCheckIn,
    simulateMissedCheckIn,
    resetDemoCheckIn,
    status: checkInStatus,
  } = useSafetyCheckIn()

  const [notice, setNotice] = useState<string | null>(null)
  const [previewText, setPreviewText] = useState<string | null>(null)

  if (!import.meta.env.DEV) return null

  function handleReset() {
    closeEmergencyPanel()
    resetDemoCheckIn()
    setPreviewText(null)
    setNotice('Simulation reset. No real contacts or Firestore records were touched.')
  }

  return (
    <Card variant="navy" className="p-6 space-y-4 border-rose-500/30 shadow-xl">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-rose-600 dark:text-rose-300 font-bold text-base">
            <ShieldAlert className="h-5 w-5 text-rose-500" />
            <span>Safety Circle Diagnostics</span>
            <Badge variant="default">DEV ONLY</Badge>
          </div>
          <p className="text-xs text-[var(--foreground-muted)]">
            Synthetic contacts and isolated check-in testing. Never opens external apps, sends messages, places calls, or writes to Firestore.
          </p>
        </div>

        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] font-bold text-amber-700 dark:text-amber-300 flex items-center gap-1.5 shrink-0">
          <FlaskConical className="h-3.5 w-3.5" />
          <span>Simulation data — no real alerts sent.</span>
        </div>
      </div>

      <div className="flex flex-wrap gap-2.5">
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            openEmergencyPanel({ syntheticContacts: SYNTHETIC_CONTACTS })
            setNotice('SIMULATION: Emergency assistance panel opened with synthetic contacts.')
          }}
        >
          Simulate emergency assistance
        </Button>

        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setPreviewText(
              buildEmergencyMessage({
                includeDisplayName: true,
                displayName: 'Demo User',
                includeLocation: true,
                locality: 'Sample Locality',
                city: 'Sample City',
                includeLocalTime: true,
              }),
            )
            setNotice('SIMULATION: Generated synthetic emergency message preview.')
          }}
        >
          Preview emergency message
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            openEmergencyPanel({
              syntheticContacts: SYNTHETIC_CONTACTS,
              simulatedLocation: { locality: 'Sample Locality', city: 'Sample City' },
            })
            setNotice('SIMULATION: Opened panel with simulated permitted locality.')
          }}
        >
          Simulate location permitted
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            openEmergencyPanel({
              syntheticContacts: SYNTHETIC_CONTACTS,
              simulatedLocationDenied: true,
            })
            setNotice('SIMULATION: Opened panel with simulated location permission denial.')
          }}
        >
          Simulate location denied
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            simulateMissedCheckIn()
            setNotice('SIMULATION: Missed check-in reminder activated.')
          }}
        >
          Simulate missed check-in
        </Button>

        <Button
          variant="outline"
          size="sm"
          leftIcon={<Clock className="h-3.5 w-3.5" />}
          onClick={() => {
            startAcceleratedDemoCheckIn(5)
            setNotice('SIMULATION: 5-second accelerated check-in timer started.')
          }}
        >
          Accelerated check-in timer
        </Button>

        <Button
          variant="outline"
          size="sm"
          leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
          onClick={handleReset}
        >
          Reset simulation
        </Button>
      </div>

      <p className="text-xs text-[var(--foreground-muted)]">
        Current check-in timer status: <strong className="uppercase">{checkInStatus}</strong>
      </p>

      {notice && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
          {notice}
        </div>
      )}

      {previewText && (
        <pre className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-xs whitespace-pre-wrap font-sans text-[var(--foreground)]">
          {previewText}
        </pre>
      )}
    </Card>
  )
}
