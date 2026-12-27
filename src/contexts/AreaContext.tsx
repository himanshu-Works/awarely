import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  type ReactNode,
} from 'react'
import { SEED_AREAS } from '@/data/seedAreas'
import type { Area } from '@/types/area'
import type { Report } from '@/types/report'
import { Timestamp } from 'firebase/firestore'
import { toFirestoreTimestamp } from '@/utils/date'

import { feedbackService, type FeedbackSubmissionResult } from '@/services/feedback.service'
import { geocodingService } from '@/services/geocoding.service'
import { firestoreService } from '@/services/firestore.service'
import {
  locationAwarenessService,
  calculateDistanceMeters,
} from '@/services/location-awareness.service'

interface AreaContextValue {
  areas: Area[]
  selectedArea: Area | null
  setSelectedArea: (area: Area | null) => void
  selectAreaById: (id: string) => void
  userReports: Report[]
  addUserReport: (reportPayload: {
    areaId: string
    areaName?: string
    rating: number
    observations?: string[]
    tags?: string[]
    customObservation?: string | null
    comfortLevel?: 'yes' | 'maybe' | 'no'
    note?: string | null
    visitTime?: 'morning' | 'afternoon' | 'evening' | 'night' | 'day'
    timeContext?: 'day' | 'evening' | 'night' | 'morning' | 'afternoon'
    photoFile?: File | null
    photoUrl?: string | null
    isAnonymous: boolean
  }) => Promise<FeedbackSubmissionResult>
  addOrSelectArea: (area: Area, notice?: string) => void
  lastElevationNotice: string | null
  clearElevationNotice: () => void
  currentLocationNotice: string | null
  currentLocationError: string | null
  clearCurrentLocationNotice: () => void
  clearCurrentLocationError: () => void
  requestCurrentLocation: () => Promise<boolean>
  updateAreaMetrics: (
    areaId: string,
    updates: Partial<Area>,
  ) => void
  coarseLocation: { lat: number; lng: number } | null
  isLocating: boolean
  requestCoarseLocation: () => void
  resetToInitialData: () => void
  locationDiagnostic: LocationDiagnostic | null
  clearLocationDiagnostic: () => void
}

export type DisplacementStage =
  | 'none'
  | 'privacy_rounding'
  | 'request_transform'
  | 'provider_feature_offset'
  | 'area_centre_offset'
  | 'marker_mismatch'

export interface LocationDisplacementReport {
  roundingDisplacementMeters: number
  requestDisplacementMeters: number
  geoapifyReturnedDisplacementMeters: number | null
  areaCentreDisplacementMeters: number | null
  markerDisplacementMeters: number
  displacementStage: DisplacementStage
}

export interface LocationDiagnostic {
  accuracyMeters: number | null
  requestAgeSeconds: number | null
  geocodingProvider: string | null
  providerStatus: string | null
  resultType: string | null
  selectedComponent: string | null
  providerDistanceMeters: number | null
  rankConfidence: number | null
  availableComponents: string[]
  resolvedLocality: string | null
  resolvedCity: string | null
  fallbackUsed: boolean
  approximateWarning: string | null
  displacement: LocationDisplacementReport | null
}

/**
 * Pure helper that compares transient coordinates using the Haversine formula
 * and returns ONLY distances in metres and the detected displacement stage.
 * Never logs, stores, or returns raw coordinates.
 */
export function computeLocationDisplacementReport(params: {
  originalCoords: { lat: number; lng: number }
  roundedCoords: { lat: number; lng: number }
  requestCoords: { lat: number; lng: number }
  returnedFeatureCoords: { lat: number; lng: number } | null
  areaCentreCoords: { lat: number; lng: number } | null
  markerCoords: { lat: number; lng: number }
  providerDistanceMeters?: number | null
}): LocationDisplacementReport {
  const {
    originalCoords,
    roundedCoords,
    requestCoords,
    returnedFeatureCoords,
    areaCentreCoords,
    markerCoords,
    providerDistanceMeters,
  } = params

  const roundingDisplacementMeters = Math.round(
    calculateDistanceMeters(
      originalCoords.lat,
      originalCoords.lng,
      roundedCoords.lat,
      roundedCoords.lng,
    ),
  )
  const requestDisplacementMeters = Math.round(
    calculateDistanceMeters(
      roundedCoords.lat,
      roundedCoords.lng,
      requestCoords.lat,
      requestCoords.lng,
    ),
  )
  const geoapifyReturnedDisplacementMeters = returnedFeatureCoords
    ? Math.round(
        calculateDistanceMeters(
          roundedCoords.lat,
          roundedCoords.lng,
          returnedFeatureCoords.lat,
          returnedFeatureCoords.lng,
        ),
      )
    : null
  const areaCentreDisplacementMeters = areaCentreCoords
    ? Math.round(
        calculateDistanceMeters(
          roundedCoords.lat,
          roundedCoords.lng,
          areaCentreCoords.lat,
          areaCentreCoords.lng,
        ),
      )
    : null
  const markerDisplacementMeters = Math.round(
    calculateDistanceMeters(
      originalCoords.lat,
      originalCoords.lng,
      markerCoords.lat,
      markerCoords.lng,
    ),
  )

  let displacementStage: DisplacementStage = 'none'
  if (roundingDisplacementMeters > 150) {
    displacementStage = 'privacy_rounding'
  } else if (requestDisplacementMeters > 1) {
    displacementStage = 'request_transform'
  } else if (Math.abs(markerDisplacementMeters - roundingDisplacementMeters) > 1) {
    displacementStage = 'marker_mismatch'
  } else if (
    (geoapifyReturnedDisplacementMeters !== null && geoapifyReturnedDisplacementMeters > 1500) ||
    (typeof providerDistanceMeters === 'number' && providerDistanceMeters > 1500)
  ) {
    displacementStage = 'provider_feature_offset'
  } else if (areaCentreDisplacementMeters !== null && areaCentreDisplacementMeters > 2500) {
    displacementStage = 'area_centre_offset'
  }

  return {
    roundingDisplacementMeters,
    requestDisplacementMeters,
    geoapifyReturnedDisplacementMeters,
    areaCentreDisplacementMeters,
    markerDisplacementMeters,
    displacementStage,
  }
}

function getAreaCentreCoords(area: Area): { lat: number; lng: number } | null {
  if (
    area.center &&
    typeof area.center.latitude === 'number' &&
    typeof area.center.longitude === 'number' &&
    (area.center.latitude !== 0 || area.center.longitude !== 0)
  ) {
    return { lat: area.center.latitude, lng: area.center.longitude }
  }
  if (
    area.bounds?.southWest &&
    area.bounds?.northEast &&
    (area.bounds.southWest.latitude !== 0 || area.bounds.southWest.longitude !== 0) &&
    (area.bounds.northEast.latitude !== 0 || area.bounds.northEast.longitude !== 0)
  ) {
    return {
      lat: (area.bounds.southWest.latitude + area.bounds.northEast.latitude) / 2,
      lng: (area.bounds.southWest.longitude + area.bounds.northEast.longitude) / 2,
    }
  }
  return null
}

const AreaContext = createContext<AreaContextValue | undefined>(undefined)

const LOCAL_REPORTS_STORAGE_KEY = 'awarely_user_submitted_reports'

export function AreaProvider({ children }: { children: ReactNode }) {
  const [areas, setAreas] = useState<Area[]>(SEED_AREAS)
  const [selectedArea, setSelectedArea] = useState<Area | null>(SEED_AREAS[0])
  const [userReports, setUserReports] = useState<Report[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_REPORTS_STORAGE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved)
        // Convert serialized timestamps back using central normalization utility
        return Array.isArray(parsed)
          ? parsed.map((r: any) => ({
              ...r,
              createdAt: r.createdAt ? toFirestoreTimestamp(r.createdAt) : undefined,
              submittedAt: r.submittedAt
                ? toFirestoreTimestamp(r.submittedAt)
                : Timestamp.now(),
              expiresAt: r.expiresAt
                ? toFirestoreTimestamp(r.expiresAt)
                : Timestamp.fromMillis(Date.now() + 90 * 86400000),
            }))
          : []
      }
    } catch (e) {
      console.warn('Failed to parse saved user reports', e)
    }
    return []
  })
  const [coarseLocation, setCoarseLocation] = useState<{ lat: number; lng: number } | null>(null)
  const [isLocating, setIsLocating] = useState(false)

  // Persist userReports
  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_REPORTS_STORAGE_KEY, JSON.stringify(userReports))
    } catch {
      // Ignore quota errors
    }
  }, [userReports])

  function selectAreaById(id: string) {
    const found = areas.find((a) => a.id === id)
    if (found) {
      locationRequestIdRef.current++
      setIsLocating(false)
      setSelectedArea(found)
    }
  }

  function selectAreaManually(area: Area | null) {
    locationRequestIdRef.current++
    setIsLocating(false)
    setSelectedArea(area)
  }

  async function addUserReport(payload: {
    areaId: string
    areaName?: string
    rating: number
    observations?: string[]
    tags?: string[]
    customObservation?: string | null
    comfortLevel?: 'yes' | 'maybe' | 'no'
    note?: string | null
    visitTime?: 'morning' | 'afternoon' | 'evening' | 'night' | 'day'
    timeContext?: 'day' | 'evening' | 'night' | 'morning' | 'afternoon'
    photoFile?: File | null
    photoUrl?: string | null
    isAnonymous: boolean
  }): Promise<FeedbackSubmissionResult> {
    const targetArea = areas.find((a) => a.id === payload.areaId) || null
    const normalizedTimeContext: 'day' | 'evening' | 'night' =
      payload.timeContext === 'day' || payload.timeContext === 'night' || payload.timeContext === 'evening'
        ? payload.timeContext
        : payload.visitTime === 'night'
        ? 'night'
        : payload.visitTime === 'evening'
        ? 'evening'
        : 'day'

    const normalizedTags = payload.tags || payload.observations || []

    // Execute through the Spark-compatible feedback pipeline.
    // Throws explicitly if unauthenticated, anonymous, invalid, duplicate, or Firestore write fails.
    const result = await feedbackService.submitReport(
      {
        areaId: payload.areaId,
        areaName: payload.areaName || targetArea?.name || 'Local Area',
        rating: payload.rating,
        timeContext: normalizedTimeContext,
        tags: normalizedTags,
        note: payload.note || null,
        photoFile: payload.photoFile || null,
        photoUrl: payload.photoUrl || null,
        isAnonymous: payload.isAnonymous,
      },
      targetArea,
    )

    const now = Timestamp.now()
    const newReport: Report = {
      id: result.reportId,
      areaId: payload.areaId,
      areaName: payload.areaName || targetArea?.name || 'Local Area',
      uid: payload.isAnonymous ? 'anonymous-contributor' : 'current-user-session',
      reporterUid: payload.isAnonymous ? null : 'current-user-session',
      isAnonymous: payload.isAnonymous,
      rating: payload.rating,
      observations: normalizedTags,
      tags: normalizedTags,
      customObservation: payload.customObservation || null,
      comfortLevel:
        payload.comfortLevel || (payload.rating >= 4 ? 'yes' : payload.rating === 3 ? 'maybe' : 'no'),
      note: payload.note || null,
      timeContext: normalizedTimeContext,
      visitTime: normalizedTimeContext,
      photoRef: null,
      photoUrl: null,
      createdAt: now,
      submittedAt: now,
      expiresAt: Timestamp.fromMillis(Date.now() + 90 * 86400000),
      moderationStatus: 'pending',
      weight: 1.0,
      platform: 'web',
      source: 'community',
    }

    // Track ONLY the user's confirmed pending submission locally.
    // Pending reports MUST NEVER alter public area scores, report counts, or awareness levels
    // until approved by an authorized administrator.
    setUserReports((prev) => [newReport, ...prev])

    return result
  }

  function updateAreaMetrics(areaId: string, updates: Partial<Area>) {
    setAreas((prev) =>
      prev.map((a) => (a.id === areaId ? { ...a, ...updates } : a)),
    )
    setSelectedArea((prev) => {
      if (!prev || prev.id !== areaId) return prev
      return { ...prev, ...updates }
    })
  }

  const [currentLocationNotice, setCurrentLocationNotice] = useState<string | null>(null)
  const [currentLocationError, setCurrentLocationError] = useState<string | null>(null)
  const [locationDiagnostic, setLocationDiagnostic] = useState<LocationDiagnostic | null>(null)
  // Monotonic token to prevent older async Near Me calls from overwriting newer results or manual search
  const locationRequestIdRef = useRef(0)

  function clearCurrentLocationNotice() {
    setCurrentLocationNotice(null)
  }

  function clearCurrentLocationError() {
    setCurrentLocationError(null)
  }

  function clearLocationDiagnostic() {
    setLocationDiagnostic(null)
  }

  function applyResolvedArea(area: Area, notice?: string) {
    setAreas((prev) => {
      const exists = prev.some((a) => a.id === area.id)
      if (exists) {
        return prev.map((a) => (a.id === area.id ? area : a))
      }
      return [area, ...prev]
    })
    setSelectedArea(area)
    if (notice) {
      setLastElevationNotice(notice)
    }
  }

  async function requestCurrentLocation(): Promise<boolean> {
    if (typeof window === 'undefined' || !('geolocation' in navigator)) {
      setCurrentLocationError("Current-location detection isn't supported by this browser.")
      return false
    }

    const requestId = ++locationRequestIdRef.current
    setIsLocating(true)
    setCurrentLocationError(null)
    const requestStartTime = Date.now()

    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          // Ignore stale geolocation callbacks superseded by newer requests or manual selection
          if (requestId !== locationRequestIdRef.current) {
            resolve(false)
            return
          }

          try {
            const rawLat = pos.coords.latitude
            const rawLng = pos.coords.longitude
            const accuracy = pos.coords.accuracy
            // Transient in-memory original position (never logged, persisted, or displayed)
            const originalCoords = { lat: rawLat, lng: rawLng }
            const requestAgeSec = Math.max(
              0,
              Math.round((Date.now() - (pos.timestamp || requestStartTime)) / 1000),
            )

            // Privacy precision: truncate to 3 decimal places (~111m) BEFORE external transmission
            const coarseLat = Math.round(rawLat * 1000) / 1000
            const coarseLng = Math.round(rawLng * 1000) / 1000
            const roundedCoords = { lat: coarseLat, lng: coarseLng }
            // Device marker ALWAYS uses the privacy-rounded browser coordinates
            const markerCoords = { lat: coarseLat, lng: coarseLng }

            // Reverse geocode coarse coordinates to geographic area (never establishments)
            const reverseDiag = await geocodingService.reverseGeocodeWithDiagnostics(coarseLat, coarseLng)
            const suggestion = reverseDiag.suggestion

            // Re-check staleness after async reverse geocode completes
            if (requestId !== locationRequestIdRef.current) {
              resolve(false)
              return
            }

            const isLowAccuracy = typeof accuracy === 'number' && accuracy > 1500
            const isModerateUncertainty = typeof accuracy === 'number' && accuracy > 250 && accuracy <= 1500
            const accuracyLabel =
              accuracy >= 1000 ? `${(accuracy / 1000).toFixed(1)} km` : `${Math.round(accuracy)} m`

            const isCatalogMatch =
              suggestion.placeId?.startsWith('cat-') ||
              suggestion.placeId?.startsWith('rev-cat-') ||
              false
            const isSeedMatch = suggestion.placeId?.startsWith('area-') || false
            const isGlobalSynthesis = suggestion.placeId?.startsWith('rev-global-') || false

            const fallbackUsed =
              typeof suggestion.fallbackUsed === 'boolean'
                ? suggestion.fallbackUsed
                : (isSeedMatch || isCatalogMatch || isGlobalSynthesis)

            const isUnresolved = isGlobalSynthesis
            const isApproximateArea = Boolean(suggestion.isApproximateArea)

            let approximateWarning: string | null = null
            if (isLowAccuracy) {
              approximateWarning = `Browser accuracy is low (~${accuracyLabel}); nearby area boundaries may be uncertain.`
            } else if (isApproximateArea) {
              approximateWarning = 'Only city-level or broad administrative information was available.'
            } else if (isModerateUncertainty) {
              approximateWarning = `Moderate accuracy (~${accuracyLabel}); location near area boundaries may be approximate.`
            }

            // If reliable geographic resolution is unavailable, fail honestly without
            // replacing selectedArea with synthetic coordinates or firing location alerts.
            if (isUnresolved) {
              const unresolvedDisplacement = computeLocationDisplacementReport({
                originalCoords,
                roundedCoords,
                requestCoords: reverseDiag.requestCoords,
                returnedFeatureCoords: reverseDiag.returnedFeatureCoords,
                areaCentreCoords: null,
                markerCoords,
                providerDistanceMeters: reverseDiag.providerDistanceMeters,
              })
              setLocationDiagnostic({
                accuracyMeters: Math.round(accuracy),
                requestAgeSeconds: requestAgeSec,
                geocodingProvider: suggestion.geocodingProvider || 'None',
                providerStatus: suggestion.providerStatus || 'UNRESOLVED',
                resultType: suggestion.geoapifyResultType || 'none',
                selectedComponent: suggestion.selectedComponent || 'unresolved',
                providerDistanceMeters: reverseDiag.providerDistanceMeters,
                rankConfidence: reverseDiag.rankConfidence,
                availableComponents: reverseDiag.availableComponents,
                resolvedLocality: null,
                resolvedCity: null,
                fallbackUsed: true,
                approximateWarning: approximateWarning || 'Reliable locality could not be resolved.',
                displacement: unresolvedDisplacement,
              })
              setCurrentLocationNotice(null)
              setCurrentLocationError(
                'Unable to determine a reliable locality for your current location. Please retry or select an area manually.',
              )
              resolve(false)
              return
            }

            const resolved = await geocodingService.resolveArea(suggestion)

            if (requestId !== locationRequestIdRef.current) {
              resolve(false)
              return
            }

            // Sync with Firestore if existing area document is present
            let finalArea = resolved.area
            try {
              const fromFirestore = await firestoreService.getArea(resolved.area.id)
              if (fromFirestore) {
                finalArea = fromFirestore
              }
            } catch {}

            if (requestId !== locationRequestIdRef.current) {
              resolve(false)
              return
            }

            // Device marker ALWAYS reflects the privacy-rounded browser position,
            // never coordinates from a nearby business or establishment.
            setCoarseLocation(markerCoords)
            applyResolvedArea(finalArea, resolved.elevationNotice)

            // Compute transient Haversine displacements (stored strictly as metres, no coords)
            const displacement = computeLocationDisplacementReport({
              originalCoords,
              roundedCoords,
              requestCoords: reverseDiag.requestCoords,
              returnedFeatureCoords: reverseDiag.returnedFeatureCoords,
              areaCentreCoords: getAreaCentreCoords(finalArea),
              markerCoords,
              providerDistanceMeters: reverseDiag.providerDistanceMeters,
            })

            // Do not trigger safety-circle / area-entry alerts on uncertain or fallback locations
            if (!isLowAccuracy && !fallbackUsed && !isApproximateArea) {
              locationAwarenessService.processLocationUpdate(
                { latitude: coarseLat, longitude: coarseLng },
                areas,
                Date.now(),
              )
            }

            // Single, clean notification (UI renders without duplicating "Current Area:")
            if (isLowAccuracy) {
              setCurrentLocationNotice(
                `Approximate location — ${finalArea.city} (accuracy about ${accuracyLabel})`,
              )
            } else if (isApproximateArea) {
              setCurrentLocationNotice(
                `Approximate location — ${finalArea.city} (city-level only, accuracy about ${accuracyLabel})`,
              )
            } else if (isModerateUncertainty) {
              setCurrentLocationNotice(
                `Current area: ${finalArea.name}, ${finalArea.city} (approximate, ±${accuracyLabel})`,
              )
            } else {
              setCurrentLocationNotice(`Current area: ${finalArea.name}, ${finalArea.city}`)
            }
            setCurrentLocationError(null)

            const providerName =
              suggestion.geocodingProvider ||
              (isSeedMatch
                ? 'Local Seed Catalog'
                : isCatalogMatch
                  ? 'Local Search Catalog'
                  : 'Geoapify')

            setLocationDiagnostic({
              accuracyMeters: Math.round(accuracy),
              requestAgeSeconds: requestAgeSec,
              geocodingProvider: providerName,
              providerStatus: suggestion.providerStatus || (fallbackUsed ? 'FALLBACK' : 'OK'),
              resultType: suggestion.geoapifyResultType || suggestion.areaType || null,
              selectedComponent: suggestion.selectedComponent || null,
              providerDistanceMeters: reverseDiag.providerDistanceMeters,
              rankConfidence: reverseDiag.rankConfidence,
              availableComponents: reverseDiag.availableComponents,
              resolvedLocality: suggestion.resolvedLocality || finalArea.name,
              resolvedCity: suggestion.resolvedCity || finalArea.city,
              fallbackUsed,
              approximateWarning,
              displacement,
            })

            resolve(true)
          } catch (err: any) {
            if (requestId !== locationRequestIdRef.current) {
              resolve(false)
              return
            }
            console.error('[Awarely] Failed to resolve current location area:', err?.message || err)
            setCurrentLocationNotice(null)
            setCurrentLocationError('Current location could not be determined. Try again.')
            resolve(false)
          } finally {
            if (requestId === locationRequestIdRef.current) {
              setIsLocating(false)
            }
          }
        },
        (err) => {
          if (requestId !== locationRequestIdRef.current) {
            resolve(false)
            return
          }
          setIsLocating(false)
          setCurrentLocationNotice(null)
          if (err.code === 1) {
            setCurrentLocationError('Location permission is required to use Near Me.')
          } else if (err.code === 2) {
            setCurrentLocationError('Current location could not be determined. Try again.')
          } else if (err.code === 3) {
            setCurrentLocationError('Location request timed out. Try again.')
          } else {
            setCurrentLocationError('Current location could not be determined. Try again.')
          }
          resolve(false)
        },
        {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 0,
        },
      )
    })
  }

  function requestCoarseLocation() {
    requestCurrentLocation().catch(() => {})
  }

  const [lastElevationNotice, setLastElevationNotice] = useState<string | null>(null)

  function addOrSelectArea(area: Area, notice?: string) {
    // Supersede any in-flight Near Me request so it cannot overwrite manual search selection
    locationRequestIdRef.current++
    setIsLocating(false)
    applyResolvedArea(area, notice)
  }

  function clearElevationNotice() {
    setLastElevationNotice(null)
  }

  function resetToInitialData() {
    setAreas(SEED_AREAS)
    setSelectedArea(SEED_AREAS[0])
    setUserReports([])
    setLastElevationNotice(null)
    setCurrentLocationNotice(null)
    setCurrentLocationError(null)
    setLocationDiagnostic(null)
    localStorage.removeItem(LOCAL_REPORTS_STORAGE_KEY)
  }

  return (
    <AreaContext.Provider
      value={{
        areas,
        selectedArea,
        setSelectedArea: selectAreaManually,
        selectAreaById,
        userReports,
        addUserReport,
        addOrSelectArea,
        lastElevationNotice,
        clearElevationNotice,
        currentLocationNotice,
        currentLocationError,
        clearCurrentLocationNotice,
        clearCurrentLocationError,
        requestCurrentLocation,
        updateAreaMetrics,
        coarseLocation,
        isLocating,
        requestCoarseLocation,
        resetToInitialData,
        locationDiagnostic,
        clearLocationDiagnostic,
      }}
    >
      {children}
    </AreaContext.Provider>
  )
}

export function useArea() {
  const ctx = useContext(AreaContext)
  if (!ctx) {
    throw new Error('useArea must be used within an <AreaProvider>')
  }
  return ctx
}
