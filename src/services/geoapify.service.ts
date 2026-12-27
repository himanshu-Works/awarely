/**
 * Geoapify Geocoding & Address Autocomplete Service.
 *
 * Implements privacy-first, zero-cost forward and reverse geocoding
 * backed by OpenStreetMap and Geoapify Free Tier (3,000 requests/day).
 *
 * Privacy & Security Guarantees:
 * - Reads API key from VITE_GEOAPIFY_API_KEY.
 * - Coordinates are always truncated to 3 decimal places (~111m) BEFORE network transmission.
 * - In-flight stale autocomplete requests are aborted via AbortController.
 * - Zero raw GPS persistence; transient React state only.
 * - Never prints or exposes the API key in logs.
 */

import type { AreaBounds } from '@/types/area'
import type { AreaSuggestion } from '@/services/geocoding.service'
import type { GeographicComponents } from '@/utils/area-resolution'

export interface GeoapifyRank {
  importance?: number
  confidence?: number
  confidence_city_level?: number
  match_type?: string
}

export interface GeoapifyFeatureProperties {
  name?: string
  formatted?: string
  address_line1?: string
  address_line2?: string
  suburb?: string
  neighbourhood?: string
  neighborhood?: string
  quarter?: string
  city_district?: string
  district?: string
  locality?: string
  city?: string
  municipality?: string
  town?: string
  village?: string
  hamlet?: string
  county?: string
  state_district?: string
  state?: string
  region?: string
  country?: string
  country_code?: string
  postcode?: string
  street?: string
  housenumber?: string
  category?: string
  result_type?: string
  distance?: number
  rank?: GeoapifyRank
  place_id?: string
  lat?: number
  lon?: number
  bbox?: [number, number, number, number]
}

export interface GeoapifyReverseGeocodeMeta {
  suggestion: AreaSuggestion | null
  providerStatus: string
  httpStatus?: number
  resultType?: string
  providerDistanceMeters?: number | null
  rankConfidence?: number | null
  availableComponents: string[]
  /** Transient in-memory comparison coordinates only; never log, persist, or display. */
  requestCoords?: { lat: number; lng: number }
  /** Transient in-memory comparison coordinates only; never log, persist, or display. */
  returnedFeatureCoords?: { lat: number; lng: number } | null
}

export interface NormalizeGeoapifyOptions {
  /**
   * When true (used for Near Me / reverse geocoding), strictly selects geographic
   * area components and NEVER promotes business/amenity/building/street names.
   */
  areaOnly?: boolean
}

export interface GeoapifyFeature {
  type: 'Feature'
  properties: GeoapifyFeatureProperties
  geometry?: {
    type: 'Point'
    coordinates: [number, number]
  }
  bbox?: [number, number, number, number]
}

export interface GeoapifyResponse {
  type: 'FeatureCollection'
  features?: GeoapifyFeature[]
}

const GEOAPIFY_BASE_URL = 'https://api.geoapify.com/v1/geocode'

/** Stale request cancellation controller for autocomplete. */
let inFlightAutocompleteAbort: AbortController | null = null

/**
 * Retrieves the configured Geoapify API key.
 * Never prints or hardcodes the key.
 */
export function getGeoapifyApiKey(): string {
  if (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GEOAPIFY_API_KEY) {
    return String(import.meta.env.VITE_GEOAPIFY_API_KEY).trim()
  }
  return ''
}

/**
 * Checks whether a valid-length Geoapify API key is present in environment.
 */
export function isGeoapifyConfigured(): boolean {
  return getGeoapifyApiKey().length > 0
}

const AREA_RESULT_TYPES = new Set([
  'neighbourhood',
  'neighborhood',
  'quarter',
  'suburb',
  'city_district',
  'district',
  'locality',
  'city',
  'town',
  'village',
  'municipality',
  'county',
  'state_district',
  'postcode',
])

const ESTABLISHMENT_RESULT_TYPES = new Set([
  'amenity',
  'building',
  'unknown',
])

const ESTABLISHMENT_CATEGORY_PREFIXES = [
  'commercial',
  'catering',
  'service',
  'office',
  'education',
  'healthcare',
  'entertainment',
  'leisure',
  'tourism',
  'accommodation',
  'religion',
  'sport',
  'building',
  'shop',
  'amenity',
  'public_transport',
]

function cleanString(value?: string | null): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Identifies whether a Geoapify feature represents a commercial establishment,
 * institution, building, or non-area POI rather than a geographic area.
 */
export function isEstablishmentFeature(p: GeoapifyFeatureProperties): boolean {
  const resultType = (p.result_type || '').toLowerCase()
  if (ESTABLISHMENT_RESULT_TYPES.has(resultType)) return true

  const category = (p.category || '').toLowerCase()
  if (
    category &&
    ESTABLISHMENT_CATEGORY_PREFIXES.some(
      (prefix) => category === prefix || category.startsWith(`${prefix}.`),
    )
  ) {
    return true
  }

  if (cleanString(p.housenumber) && !AREA_RESULT_TYPES.has(resultType)) {
    return true
  }

  return false
}

/**
 * Extracts normalized geographic area components in strict area-first priority.
 * Never uses business names, amenity names, building names, street names, or address_line1.
 */
export function selectGeographicAreaFromProperties(p: GeoapifyFeatureProperties): {
  primaryLocality: string | null
  selectedComponent: string | null
  areaType: AreaSuggestion['areaType']
  city: string | null
  state: string
  country: string
  countryCode: string | undefined
  isApproximateArea: boolean
  neighborhood: string | null
  sublocality: string | null
} {
  const neighbourhood = cleanString(p.neighbourhood) || cleanString(p.neighborhood)
  const quarter = cleanString(p.quarter)
  const suburb = cleanString(p.suburb)
  const cityDistrict = cleanString(p.city_district)
  const district = cleanString(p.district)
  const localityProp = cleanString(p.locality)
  const village = cleanString(p.village)
  const hamlet = cleanString(p.hamlet)
  const town = cleanString(p.town)
  const municipality = cleanString(p.municipality)
  const cityProp = cleanString(p.city)
  const stateDistrict = cleanString(p.state_district)
  const county = cleanString(p.county)
  const state = cleanString(p.state) || cleanString(p.region) || ''
  const country = cleanString(p.country) || 'Global'
  const countryCode = cleanString(p.country_code)?.toUpperCase()

  const city =
    cityProp ||
    town ||
    municipality ||
    village ||
    cityDistrict ||
    county ||
    stateDistrict ||
    null

  let primaryLocality: string | null = null
  let selectedComponent: string | null = null
  let areaType: AreaSuggestion['areaType'] = 'locality'
  let isApproximateArea = false

  if (neighbourhood) {
    primaryLocality = neighbourhood
    selectedComponent = 'neighbourhood'
    areaType = 'neighborhood'
  } else if (quarter) {
    primaryLocality = quarter
    selectedComponent = 'quarter'
    areaType = 'neighborhood'
  } else if (suburb) {
    primaryLocality = suburb
    selectedComponent = 'suburb'
    areaType = 'neighborhood'
  } else if (cityDistrict) {
    primaryLocality = cityDistrict
    selectedComponent = 'city_district'
    areaType = 'district'
  } else if (district) {
    primaryLocality = district
    selectedComponent = 'district'
    areaType = 'district'
  } else if (localityProp) {
    primaryLocality = localityProp
    selectedComponent = 'locality'
    areaType = 'locality'
  } else if (village) {
    primaryLocality = village
    selectedComponent = 'village'
    areaType = 'locality'
  } else if (hamlet) {
    primaryLocality = hamlet
    selectedComponent = 'hamlet'
    areaType = 'locality'
  } else if (town) {
    primaryLocality = town
    selectedComponent = 'town'
    areaType = 'locality'
  } else if (cityProp) {
    primaryLocality = cityProp
    selectedComponent = 'city'
    areaType = 'locality'
    isApproximateArea = true
  } else if (municipality) {
    primaryLocality = municipality
    selectedComponent = 'municipality'
    areaType = 'locality'
    isApproximateArea = true
  } else if (stateDistrict) {
    primaryLocality = stateDistrict
    selectedComponent = 'state_district'
    areaType = 'district'
    isApproximateArea = true
  } else if (county) {
    primaryLocality = county
    selectedComponent = 'county'
    areaType = 'district'
    isApproximateArea = true
  }

  return {
    primaryLocality,
    selectedComponent,
    areaType,
    city,
    state,
    country,
    countryCode,
    isApproximateArea,
    neighborhood: neighbourhood || quarter,
    sublocality: suburb || cityDistrict || district,
  }
}

/** Maximum acceptable distance (metres) for accepting an establishment-derived locality. */
const MAX_ESTABLISHMENT_DISTANCE_METERS = 1500

/**
 * Returns the list of populated geographic component key names (no values/addresses).
 */
export function getAvailableGeographicComponents(p: GeoapifyFeatureProperties): string[] {
  const keys: Array<keyof GeoapifyFeatureProperties> = [
    'neighbourhood',
    'neighborhood',
    'quarter',
    'suburb',
    'city_district',
    'district',
    'locality',
    'village',
    'hamlet',
    'town',
    'municipality',
    'city',
    'state_district',
    'county',
    'state',
    'region',
    'country',
    'postcode',
  ]
  return keys.filter((key) => {
    const val = p[key]
    return typeof val === 'string' && val.trim().length > 0
  })
}

/**
 * Scores a Geoapify reverse-geocode feature by geographic area quality, distance, and confidence.
 * Higher score = more suitable as an area-level Near Me result.
 * Returns -1 to reject unusable features or distant commercial establishments.
 */
function scoreReverseGeocodeFeature(feature: GeoapifyFeature): number {
  const p = feature.properties || {}
  const geo = selectGeographicAreaFromProperties(p)
  if (!geo.primaryLocality) return -1

  let score = 0
  const resultType = (p.result_type || '').toLowerCase()
  const isEstab = isEstablishmentFeature(p)
  const isRoad = resultType === 'street'
  const distanceMeters = typeof p.distance === 'number' && Number.isFinite(p.distance) ? p.distance : null

  // Reject distant commercial establishments / buildings so a faraway cafe can never drive Near Me
  if (isEstab && distanceMeters !== null && distanceMeters > MAX_ESTABLISHMENT_DISTANCE_METERS) {
    return -1
  }

  // Prefer genuine area features over establishments, buildings, or streets
  if (AREA_RESULT_TYPES.has(resultType) && !isEstab && !isRoad) {
    score += 100
  } else if (!isEstab && !isRoad) {
    score += 40
  }

  // Factor in provider-reported distance (metres)
  if (distanceMeters !== null) {
    if (isEstab && distanceMeters > 500) {
      score -= 80
    } else if (distanceMeters > 3000) {
      score -= 60
    } else if (distanceMeters <= 300) {
      score += 20
    }
  }

  // Factor in provider rank confidence (0..1)
  if (typeof p.rank?.confidence === 'number' && Number.isFinite(p.rank.confidence)) {
    score += Math.round(Math.max(0, Math.min(1, p.rank.confidence)) * 25)
  }

  // Prefer finer geographic hierarchy
  const componentScores: Record<string, number> = {
    neighbourhood: 60,
    quarter: 56,
    suburb: 52,
    city_district: 44,
    district: 40,
    locality: 36,
    village: 32,
    hamlet: 28,
    town: 26,
    city: 18,
    municipality: 16,
    state_district: 12,
    county: 10,
  }
  if (geo.selectedComponent) {
    score += componentScores[geo.selectedComponent] || 0
  }

  // Prefer features that include city and country context
  if (geo.city) score += 8
  if (p.country) score += 4
  if (Array.isArray(p.bbox || feature.bbox)) score += 6

  return score
}

/**
 * Maps a Geoapify GeoJSON feature to an Awarely AreaSuggestion.
 *
 * In `areaOnly` mode (used by Near Me reverse geocoding), business/POI/building/street
 * names are strictly ignored in favor of containing geographic area components.
 * Returns null in `areaOnly` mode if no valid geographic component exists.
 */
export function normalizeGeoapifyFeature(
  feature: GeoapifyFeature,
  fallbackCoords: { lat: number; lng: number } | undefined,
  options: { areaOnly: true },
): AreaSuggestion | null
export function normalizeGeoapifyFeature(
  feature: GeoapifyFeature,
  fallbackCoords?: { lat: number; lng: number },
  options?: { areaOnly?: false },
): AreaSuggestion
export function normalizeGeoapifyFeature(
  feature: GeoapifyFeature,
  fallbackCoords?: { lat: number; lng: number },
  options?: NormalizeGeoapifyOptions,
): AreaSuggestion | null {
  const p = feature.properties || {}
  const areaOnly = options?.areaOnly === true

  const geo = selectGeographicAreaFromProperties(p)
  const resultType = (p.result_type || '').toLowerCase() || undefined
  const isEstab = isEstablishmentFeature(p)
  const isRoad =
    resultType === 'street' ||
    Boolean(cleanString(p.street) && !geo.neighborhood && !geo.sublocality && !cleanString(p.city))

  if (areaOnly && !geo.primaryLocality) {
    return null
  }

  const city = geo.city || geo.primaryLocality || 'Local Area'

  let primaryName: string
  let selectedComponent: string | undefined = geo.selectedComponent || undefined
  let areaType: AreaSuggestion['areaType'] = geo.areaType
  let isApproximateArea = geo.isApproximateArea

  if (areaOnly) {
    // STRICT AREA-ONLY MODE: never use p.name, p.street, or p.address_line1
    primaryName = geo.primaryLocality!
    if (isEstab || isRoad) {
      // Elevation succeeded: extracted containing area from establishment/street feature
      areaType = geo.areaType
    } else if (resultType === 'postcode' && !geo.neighborhood && !geo.sublocality && !cleanString(p.city)) {
      areaType = 'district'
    }
  } else {
    // MANUAL SEARCH / AUTOCOMPLETE MODE: preserve street/landmark/POI discovery
    // while mapping safety context to containing area via containingAreaHint.
    primaryName =
      cleanString(p.name) ||
      geo.primaryLocality ||
      cleanString(p.address_line1) ||
      'Local Area'

    if (isRoad) {
      areaType = 'road'
    } else if (resultType === 'amenity') {
      areaType = 'station'
    } else if (geo.neighborhood || resultType === 'neighbourhood' || resultType === 'quarter') {
      areaType = 'neighborhood'
    } else if (geo.sublocality || resultType === 'suburb') {
      areaType = 'neighborhood'
    } else if (p.postcode && resultType === 'postcode') {
      areaType = 'district'
    }

    if (cleanString(p.name) && (isEstab || isRoad) && geo.primaryLocality) {
      selectedComponent = geo.selectedComponent || undefined
    }
  }

  const secondaryParts = [city, geo.state, geo.country].filter(Boolean)
  const filteredSecondary: string[] = []
  secondaryParts.forEach((part) => {
    if (!filteredSecondary.includes(part) && part !== primaryName) {
      filteredSecondary.push(part)
    }
  })
  const secondaryText = filteredSecondary.length > 0 ? filteredSecondary.join(', ') : geo.country

  // Parse bounding box: GeoJSON bbox is [min_lon, min_lat, max_lon, max_lat]
  // Never reuse an establishment's tight building bbox as an area boundary.
  const bbox = p.bbox || feature.bbox
  let bounds: AreaBounds | undefined
  if (Array.isArray(bbox) && bbox.length === 4 && !(areaOnly && (isEstab || isRoad))) {
    bounds = {
      southWest: { latitude: bbox[1], longitude: bbox[0] },
      northEast: { latitude: bbox[3], longitude: bbox[2] },
    }
  }

  // Never let a business/POI/building coordinate replace the area/device coordinates
  const featureLat = p.lat ?? feature.geometry?.coordinates?.[1]
  const featureLng = p.lon ?? feature.geometry?.coordinates?.[0]
  const useFeatureCoords =
    typeof featureLat === 'number' &&
    typeof featureLng === 'number' &&
    !(areaOnly && (isEstab || isRoad))

  const lat = useFeatureCoords ? featureLat : fallbackCoords?.lat
  const lng = useFeatureCoords ? featureLng : fallbackCoords?.lng
  const coordinates =
    typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : undefined

  const containingAreaHint =
    isRoad || (!areaOnly && isEstab)
      ? geo.sublocality || geo.neighborhood || geo.primaryLocality || city
      : undefined

  // In area-only reverse geocoding, the returned suggestion IS the containing area,
  // not a raw road or establishment.
  const finalIsRoad = areaOnly ? false : isRoad
  const finalPlaceId =
    areaOnly && (isEstab || isRoad)
      ? `geoapify-area-${geo.countryCode?.toLowerCase() || 'xx'}-${(geo.city || primaryName).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${primaryName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
      : p.place_id
        ? `geoapify-${p.place_id}`
        : `geoapify-${lat ?? 0}-${lng ?? 0}`

  return {
    placeId: finalPlaceId,
    mainText: primaryName,
    secondaryText,
    areaType,
    isRoad: finalIsRoad,
    isEstablishment: isEstab,
    coordinates,
    bounds,
    containingAreaHint,
    resolutionSource: 'Geoapify Geocoder (OpenStreetMap)',
    geocodingProvider: 'Geoapify',
    providerStatus: 'OK',
    geoapifyResultType: resultType,
    providerDistanceMeters:
      typeof p.distance === 'number' && Number.isFinite(p.distance) ? Math.round(p.distance) : null,
    rankConfidence:
      typeof p.rank?.confidence === 'number' && Number.isFinite(p.rank.confidence)
        ? p.rank.confidence
        : null,
    availableComponents: getAvailableGeographicComponents(p),
    selectedComponent,
    resolvedLocality: areaOnly ? primaryName : geo.primaryLocality || undefined,
    resolvedCity: geo.city || undefined,
    countryCode: geo.countryCode,
    isApproximateArea: areaOnly ? isApproximateArea : geo.isApproximateArea,
    fallbackUsed: false,
  }
}

/**
 * Maps Geoapify feature properties to Awarely GeographicComponents.
 */
export function mapGeoapifyToGeographicComponents(
  properties: GeoapifyFeatureProperties,
  originalQuery = '',
): GeographicComponents {
  const neighborhood =
    cleanString(properties.neighbourhood) ||
    cleanString(properties.neighborhood) ||
    cleanString(properties.quarter)
  const sublocality =
    cleanString(properties.suburb) ||
    cleanString(properties.city_district) ||
    cleanString(properties.district)
  const locality =
    cleanString(properties.locality) ||
    cleanString(properties.city) ||
    cleanString(properties.town) ||
    cleanString(properties.village) ||
    cleanString(properties.hamlet)
  const postalCode = cleanString(properties.postcode)
  const city =
    cleanString(properties.city) ||
    cleanString(properties.town) ||
    cleanString(properties.municipality) ||
    cleanString(properties.county) ||
    cleanString(properties.state_district) ||
    locality ||
    'Metro Region'
  const state = cleanString(properties.state) || cleanString(properties.region)
  const country = cleanString(properties.country) || 'Region'
  const countryCode = cleanString(properties.country_code)?.toUpperCase() || 'XX'
  const route = cleanString(properties.street)

  const isRoad =
    properties.result_type === 'street' ||
    (route !== null && !neighborhood && !sublocality && !locality)

  let primaryAreaType: GeographicComponents['primaryAreaType'] = 'locality'
  if (neighborhood) {
    primaryAreaType = 'neighborhood'
  } else if (sublocality) {
    primaryAreaType = 'sublocality'
  } else if (locality) {
    primaryAreaType = 'locality'
  } else if (properties.result_type === 'amenity') {
    primaryAreaType = 'station'
  } else if (isRoad) {
    primaryAreaType = 'road_fallback'
  } else {
    primaryAreaType = 'district'
  }

  return {
    neighborhood,
    sublocality,
    locality,
    postalCode,
    city,
    state,
    country,
    countryCode,
    route,
    primaryAreaType,
    isRoadDerived: isRoad,
    originalQuery,
  }
}

export const geoapifyService = {
  /**
   * Reverse geocodes coarse coordinates using Geoapify's reverse-geocoding API
   * and returns both the normalized area suggestion and sanitized provider metadata.
   *
   * Uses a single request with `limit=5` to evaluate multiple candidate features
   * and select the best geographic area component (never a cafe/shop/building name).
   * Coordinate precision is client-side truncated to 3 decimals (~111m) for privacy.
   */
  async reverseGeocodeWithMeta(lat: number, lng: number): Promise<GeoapifyReverseGeocodeMeta> {
    const apiKey = getGeoapifyApiKey()
    if (!apiKey) {
      return {
        suggestion: null,
        providerStatus: 'UNCONFIGURED',
        availableComponents: [],
      }
    }

    // Privacy truncation: truncate to 3 decimals before external transmission
    const coarseLat = Math.round(lat * 1000) / 1000
    const coarseLng = Math.round(lng * 1000) / 1000
    const requestCoords = { lat: coarseLat, lng: coarseLng }

    const url = `${GEOAPIFY_BASE_URL}/reverse?lat=${coarseLat}&lon=${coarseLng}&limit=5&format=geojson&apiKey=${encodeURIComponent(apiKey)}`

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          console.warn('[Awarely] Geoapify authentication error (HTTP ' + response.status + '). Falling back.')
        } else if (response.status === 429) {
          console.warn('[Awarely] Geoapify rate limit reached (HTTP 429). Falling back to catalog/dynamic synthesis.')
        } else {
          console.warn('[Awarely] Geoapify reverse geocode HTTP ' + response.status)
        }
        return {
          suggestion: null,
          providerStatus: `HTTP_${response.status}`,
          httpStatus: response.status,
          availableComponents: [],
          requestCoords,
        }
      }

      const data: GeoapifyResponse = await response.json()
      if (!data || !Array.isArray(data.features) || data.features.length === 0) {
        console.warn('[Awarely] Geoapify reverse geocode returned no features.')
        return {
          suggestion: null,
          providerStatus: 'EMPTY_RESULTS',
          httpStatus: response.status,
          availableComponents: [],
          requestCoords,
        }
      }

      // Rank candidate features to prefer genuine area-level entries over distant establishments
      const scored = data.features.map((feature, index) => ({
        feature,
        index,
        score: scoreReverseGeocodeFeature(feature),
      }))
      const ranked = scored
        .filter((entry) => entry.score >= 0)
        .sort((a, b) => b.score - a.score || a.index - b.index)

      for (const candidate of ranked) {
        const normalized = normalizeGeoapifyFeature(
          candidate.feature,
          requestCoords,
          { areaOnly: true },
        )
        if (normalized) {
          const cp = candidate.feature.properties || {}
          const rLat = cp.lat ?? candidate.feature.geometry?.coordinates?.[1]
          const rLng = cp.lon ?? candidate.feature.geometry?.coordinates?.[0]
          const returnedFeatureCoords =
            typeof rLat === 'number' && typeof rLng === 'number'
              ? { lat: rLat, lng: rLng }
              : null

          return {
            suggestion: normalized,
            providerStatus: 'OK',
            httpStatus: response.status,
            resultType: normalized.geoapifyResultType,
            providerDistanceMeters: normalized.providerDistanceMeters ?? null,
            rankConfidence: normalized.rankConfidence ?? null,
            availableComponents: normalized.availableComponents || [],
            requestCoords,
            returnedFeatureCoords,
          }
        }
      }

      // Distinguish distant establishment rejection vs. missing geographic components
      const firstFeature = data.features[0]
      const fp = firstFeature?.properties || {}
      const fpGeo = selectGeographicAreaFromProperties(fp)
      const fLat = fp.lat ?? firstFeature?.geometry?.coordinates?.[1]
      const fLng = fp.lon ?? firstFeature?.geometry?.coordinates?.[0]
      const firstReturnedCoords =
        typeof fLat === 'number' && typeof fLng === 'number'
          ? { lat: fLat, lng: fLng }
          : null

      const rejectedDistantEstablishment =
        isEstablishmentFeature(fp) &&
        typeof fp.distance === 'number' &&
        fp.distance > MAX_ESTABLISHMENT_DISTANCE_METERS &&
        Boolean(fpGeo.primaryLocality)

      if (rejectedDistantEstablishment) {
        console.warn('[Awarely] Geoapify reverse geocode rejected distant establishment result.')
        return {
          suggestion: null,
          providerStatus: 'DISTANT_ESTABLISHMENT_REJECTED',
          httpStatus: response.status,
          resultType: (fp.result_type || '').toLowerCase() || undefined,
          providerDistanceMeters: Math.round(fp.distance!),
          rankConfidence:
            typeof fp.rank?.confidence === 'number' && Number.isFinite(fp.rank.confidence)
              ? fp.rank.confidence
              : null,
          availableComponents: getAvailableGeographicComponents(fp),
          requestCoords,
          returnedFeatureCoords: firstReturnedCoords,
        }
      }

      console.warn('[Awarely] Geoapify reverse geocode features lacked usable geographic area components.')
      return {
        suggestion: null,
        providerStatus: 'NO_GEOGRAPHIC_COMPONENT',
        httpStatus: response.status,
        resultType: (fp.result_type || '').toLowerCase() || undefined,
        providerDistanceMeters:
          typeof fp.distance === 'number' && Number.isFinite(fp.distance) ? Math.round(fp.distance) : null,
        rankConfidence:
          typeof fp.rank?.confidence === 'number' && Number.isFinite(fp.rank.confidence)
            ? fp.rank.confidence
            : null,
        availableComponents: getAvailableGeographicComponents(fp),
        requestCoords,
        returnedFeatureCoords: firstReturnedCoords,
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { suggestion: null, providerStatus: 'ABORTED', availableComponents: [], requestCoords }
      }
      console.warn('[Awarely] Geoapify reverse geocoding network error:', err?.message || err)
      return { suggestion: null, providerStatus: 'NETWORK_ERROR', availableComponents: [], requestCoords }
    }
  },

  /**
   * Reverse geocodes coarse coordinates using Geoapify's reverse-geocoding API.
   * Returns an area-level AreaSuggestion or null if unavailable.
   */
  async reverseGeocode(lat: number, lng: number): Promise<AreaSuggestion | null> {
    const meta = await this.reverseGeocodeWithMeta(lat, lng)
    return meta.suggestion
  },

  /**
   * Searches and autocompletes address/locality queries using Geoapify.
   * Cancels any prior in-flight autocomplete queries to avoid stale responses.
   * Enforces a minimum 2-character requirement.
   */
  async autocomplete(query: string): Promise<AreaSuggestion[]> {
    const q = query.trim()
    if (!q || q.length < 2) {
      return []
    }

    const apiKey = getGeoapifyApiKey()
    if (!apiKey) {
      return []
    }

    // Cancel in-flight request if user is still typing
    if (inFlightAutocompleteAbort) {
      inFlightAutocompleteAbort.abort()
      inFlightAutocompleteAbort = null
    }

    const controller = new AbortController()
    inFlightAutocompleteAbort = controller

    // Supported parameters only; omit `type` to search all relevant place levels
    const url = `${GEOAPIFY_BASE_URL}/autocomplete?text=${encodeURIComponent(q)}&format=geojson&apiKey=${encodeURIComponent(apiKey)}`

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          console.warn('[Awarely] Geoapify autocomplete authorization notice (HTTP ' + response.status + ')')
        } else if (response.status === 429) {
          console.warn('[Awarely] Geoapify autocomplete rate limit notice (HTTP 429)')
        }
        return []
      }

      const data: GeoapifyResponse = await response.json()
      if (!data || !Array.isArray(data.features) || data.features.length === 0) {
        return []
      }

      return data.features
        .map((f) => normalizeGeoapifyFeature(f))
        .filter((s): s is AreaSuggestion => s !== null)
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        // Query superseded by subsequent keystroke — silently ignore
        return []
      }
      console.warn('[Awarely] Geoapify autocomplete error:', err?.message || err)
      return []
    } finally {
      if (inFlightAutocompleteAbort === controller) {
        inFlightAutocompleteAbort = null
      }
    }
  },
}
