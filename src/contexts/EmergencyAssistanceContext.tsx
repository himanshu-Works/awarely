import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { TrustedContact } from '@/types/user'

export interface EmergencySimulationOptions {
  syntheticContacts?: TrustedContact[]
  simulatedLocation?: { locality: string; city: string } | null
  simulatedLocationDenied?: boolean
}

interface EmergencyAssistanceContextValue {
  isOpen: boolean
  simulation: EmergencySimulationOptions | null
  openEmergencyPanel: (simulation?: EmergencySimulationOptions | null) => void
  closeEmergencyPanel: () => void
}

const EmergencyAssistanceContext = createContext<EmergencyAssistanceContextValue | null>(null)

export function EmergencyAssistanceProvider({ children }: { children: React.ReactNode }) {
  const [isOpen, setIsOpen] = useState(false)
  const [simulation, setSimulation] = useState<EmergencySimulationOptions | null>(null)

  const openEmergencyPanel = useCallback((sim?: EmergencySimulationOptions | null) => {
    setSimulation(import.meta.env.DEV && sim ? sim : null)
    setIsOpen(true)
  }, [])

  const closeEmergencyPanel = useCallback(() => {
    setIsOpen(false)
    setSimulation(null)
  }, [])

  const value = useMemo(
    () => ({
      isOpen,
      simulation,
      openEmergencyPanel,
      closeEmergencyPanel,
    }),
    [isOpen, simulation, openEmergencyPanel, closeEmergencyPanel],
  )

  return (
    <EmergencyAssistanceContext.Provider value={value}>
      {children}
    </EmergencyAssistanceContext.Provider>
  )
}

export function useEmergencyAssistance(): EmergencyAssistanceContextValue {
  const ctx = useContext(EmergencyAssistanceContext)
  if (!ctx) {
    throw new Error('useEmergencyAssistance must be used within EmergencyAssistanceProvider')
  }
  return ctx
}
