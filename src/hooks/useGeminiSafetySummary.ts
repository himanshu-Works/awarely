import { useCallback, useEffect, useRef, useState } from 'react'
import type { Area } from '@/types/area'
import {
  geminiService,
  type GeminiSafetySummaryResult,
} from '@/services/gemini.service'

/**
 * Shared React hook for explicit, user-triggered Gemini safety summary generation.
 *
 * Quota & stale-response invariants:
 * - NEVER calls Gemini automatically on mount, render, or area change.
 * - Immediately displays a deterministic preview (or honest zero-report state).
 * - Protects against duplicate concurrent clicks and stale responses after area changes.
 */
export function useGeminiSafetySummary(area: Area | null) {
  const [result, setResult] = useState<GeminiSafetySummaryResult | null>(() =>
    area ? geminiService.buildDeterministicPreview(area) : null,
  )
  const [isGenerating, setIsGenerating] = useState(false)
  const requestSeqRef = useRef(0)
  const activeAreaIdRef = useRef<string | null>(area?.id ?? null)

  // When selected area or approved report count changes, reset to deterministic preview
  // and invalidate any in-flight response belonging to the previous area.
  useEffect(() => {
    requestSeqRef.current += 1
    activeAreaIdRef.current = area?.id ?? null
    setIsGenerating(false)
    if (!area) {
      setResult(null)
      return
    }
    setResult(geminiService.buildDeterministicPreview(area))
  }, [area?.id, area?.reportCount, area?.overallScore])

  const generate = useCallback(
    async (forceRefresh = false) => {
      if (!area || isGenerating) return
      const currentSeq = ++requestSeqRef.current
      const requestedAreaId = area.id
      setIsGenerating(true)

      try {
        const nextResult = await geminiService.generateForArea(area, {
          forceRefresh,
        })
        // Discard stale response if user switched areas or started another request
        if (
          requestSeqRef.current !== currentSeq ||
          activeAreaIdRef.current !== requestedAreaId
        ) {
          return
        }
        setResult(nextResult)
      } finally {
        if (requestSeqRef.current === currentSeq) {
          setIsGenerating(false)
        }
      }
    },
    [area, isGenerating],
  )

  return {
    result,
    isGenerating,
    generate,
  }
}
