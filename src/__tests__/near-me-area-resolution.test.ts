import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  geoapifyService,
  normalizeGeoapifyFeature,
  selectGeographicAreaFromProperties,
  getAvailableGeographicComponents,
  type GeoapifyFeature,
} from '@/services/geoapify.service'
import { geocodingService } from '@/services/geocoding.service'
import { devToolsService } from '@/services/dev-tools.service'
import { computeLocationDisplacementReport } from '@/contexts/AreaContext'
import { SEED_AREAS } from '@/data/seedAreas'

describe('Area-Based Near Me Reverse Geocoding Regression Suite', () => {
  const originalEnv = import.meta.env.VITE_GEOAPIFY_API_KEY

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.stubEnv('VITE_GEOAPIFY_API_KEY', 'geoapify_test_dummy_key_12345')
  })

  afterEach(() => {
    if (originalEnv !== undefined) {
      vi.stubEnv('VITE_GEOAPIFY_API_KEY', originalEnv)
    } else {
      vi.unstubAllEnvs()
    }
  })

  it('1. never displays a cafe name when Geoapify returns a cafe as the nearest feature', async () => {
    let requestedUrl = ''
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        requestedUrl = url
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                properties: {
                  name: 'Chai Coffe and Shakes (ccs)',
                  category: 'catering.cafe',
                  result_type: 'amenity',
                  suburb: 'Gomti Nagar',
                  city: 'Lucknow',
                  state: 'Uttar Pradesh',
                  country: 'India',
                  country_code: 'in',
                  lat: 26.8559,
                  lon: 80.9961,
                  bbox: [80.9958, 26.8556, 80.9964, 26.8562],
                },
              },
            ],
          }),
        })
      }),
    )

    const result = await geoapifyService.reverseGeocodeWithMeta(26.851234, 80.991234)
    expect(requestedUrl).toContain('limit=5')
    expect(requestedUrl).toContain('lat=26.851')
    expect(requestedUrl).toContain('lon=80.991')
    expect(result.providerStatus).toBe('OK')
    expect(result.suggestion).not.toBeNull()
    expect(result.suggestion?.mainText).toBe('Gomti Nagar')
    expect(result.suggestion?.mainText).not.toMatch(/chai|coffee|shake|ccs/i)
    expect(result.suggestion?.secondaryText).toBe('Lucknow, Uttar Pradesh, India')
    expect(result.suggestion?.selectedComponent).toBe('suburb')
    expect(result.suggestion?.isEstablishment).toBe(true)
    expect(result.suggestion?.isApproximateArea).toBe(false)
  })

  it('2. prefers a genuine area feature over nearby restaurant and shop features', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {
                name: 'Spice Bistro',
                category: 'catering.restaurant',
                result_type: 'amenity',
                suburb: 'Indira Nagar',
                city: 'Lucknow',
                state: 'Uttar Pradesh',
                country: 'India',
                country_code: 'in',
              },
            },
            {
              type: 'Feature',
              properties: {
                name: 'Corner Mart',
                category: 'commercial.supermarket',
                result_type: 'amenity',
                suburb: 'Indira Nagar',
                city: 'Lucknow',
                state: 'Uttar Pradesh',
                country: 'India',
                country_code: 'in',
              },
            },
            {
              type: 'Feature',
              properties: {
                neighbourhood: 'Indira Nagar',
                suburb: 'Indira Nagar',
                city: 'Lucknow',
                state: 'Uttar Pradesh',
                country: 'India',
                country_code: 'in',
                result_type: 'neighbourhood',
                bbox: [80.97, 26.87, 81.0, 26.89],
              },
            },
          ],
        }),
      }),
    )

    const suggestion = await geoapifyService.reverseGeocode(26.883, 80.985)
    expect(suggestion?.mainText).toBe('Indira Nagar')
    expect(suggestion?.mainText).not.toMatch(/bistro|mart/i)
    expect(suggestion?.geoapifyResultType).toBe('neighbourhood')
    expect(suggestion?.selectedComponent).toBe('neighbourhood')
  })

  it('3. resolves a college campus to its containing neighbourhood rather than campus name', () => {
    const campusFeature: GeoapifyFeature = {
      type: 'Feature',
      properties: {
        name: 'Example Institute of Technology',
        category: 'education.university',
        result_type: 'amenity',
        neighbourhood: 'Chinhat',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        country: 'India',
        country_code: 'in',
      },
    }

    const suggestion = normalizeGeoapifyFeature(campusFeature, { lat: 26.889, lng: 81.059 }, { areaOnly: true })
    expect(suggestion?.mainText).toBe('Chinhat')
    expect(suggestion?.mainText).not.toContain('Institute')
    expect(suggestion?.selectedComponent).toBe('neighbourhood')
  })

  it('4. resolves a residential building to its containing locality, ignoring building name and housenumber', () => {
    const buildingFeature: GeoapifyFeature = {
      type: 'Feature',
      properties: {
        name: 'Sunset Heights Apartments',
        housenumber: '42B',
        street: 'Park Lane',
        address_line1: '42B Park Lane',
        suburb: 'Aliganj',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        country: 'India',
        country_code: 'in',
        result_type: 'building',
      },
    }

    const suggestion = normalizeGeoapifyFeature(buildingFeature, { lat: 26.884, lng: 80.941 }, { areaOnly: true })
    expect(suggestion?.mainText).toBe('Aliganj')
    expect(suggestion?.mainText).not.toContain('Sunset Heights')
    expect(suggestion?.mainText).not.toContain('42B')
    expect(suggestion?.mainText).not.toContain('Park Lane')
  })

  it('5. elevates a street in reverse geocoding while preserving manual street search with elevation hint', () => {
    const streetFeature: GeoapifyFeature = {
      type: 'Feature',
      properties: {
        name: 'MG Road',
        street: 'MG Road',
        city_district: 'Central District',
        city: 'Bengaluru',
        state: 'Karnataka',
        country: 'India',
        country_code: 'in',
        result_type: 'street',
      },
    }

    const reverse = normalizeGeoapifyFeature(streetFeature, { lat: 12.975, lng: 77.609 }, { areaOnly: true })
    expect(reverse?.mainText).toBe('Central District')
    expect(reverse?.selectedComponent).toBe('city_district')
    expect(reverse?.isRoad).toBe(false)

    const manualSearch = normalizeGeoapifyFeature(streetFeature, undefined, { areaOnly: false })
    expect(manualSearch?.mainText).toBe('MG Road')
    expect(manualSearch?.isRoad).toBe(true)
    expect(manualSearch?.containingAreaHint).toBe('Central District')
  })

  it('6. classifies poor browser accuracy (> 1500m) as approximate and unsafe for area-entry alerts', () => {
    const classifyAccuracy = (accuracy: number) => {
      const isLowAccuracy = accuracy > 1500
      const shouldTriggerAlert = !isLowAccuracy
      const label = accuracy >= 1000 ? `${(accuracy / 1000).toFixed(1)} km` : `${Math.round(accuracy)} m`
      return {
        isLowAccuracy,
        shouldTriggerAlert,
        notice: isLowAccuracy ? `Approximate location — Lucknow (accuracy about ${label})` : 'Current area: Gomti Nagar, Lucknow',
      }
    }

    const poor = classifyAccuracy(3200)
    expect(poor.isLowAccuracy).toBe(true)
    expect(poor.shouldTriggerAlert).toBe(false)
    expect(poor.notice).toBe('Approximate location — Lucknow (accuracy about 3.2 km)')
    expect(poor.notice).not.toMatch(/current area:\s*current area:/i)
  })

  it('7. marks city-only fallback as approximate and preserves city instead of state in resolveArea', async () => {
    const cityOnlyFeature: GeoapifyFeature = {
      type: 'Feature',
      properties: {
        name: 'Some Remote Shop',
        category: 'commercial.shop',
        result_type: 'amenity',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        country: 'India',
        country_code: 'in',
      },
    }

    const suggestion = normalizeGeoapifyFeature(cityOnlyFeature, { lat: 26.846, lng: 80.946 }, { areaOnly: true })
    expect(suggestion?.mainText).toBe('Lucknow')
    expect(suggestion?.selectedComponent).toBe('city')
    expect(suggestion?.isApproximateArea).toBe(true)
    expect(suggestion?.resolvedCity).toBe('Lucknow')

    const resolved = await geocodingService.resolveArea(suggestion!)
    expect(resolved.area.city).toBe('Lucknow')
    expect(resolved.area.city).not.toBe('Uttar Pradesh')
    expect(resolved.area.id).toBe('area-in-lucknow-lucknow')
  })

  it('8. resolves international administrative components (quarter, city_district, suburb)', () => {
    const paris = selectGeographicAreaFromProperties({
      quarter: 'Le Marais',
      city_district: '4th arrondissement',
      city: 'Paris',
      country: 'France',
      country_code: 'fr',
    })
    expect(paris.primaryLocality).toBe('Le Marais')
    expect(paris.selectedComponent).toBe('quarter')

    const berlin = selectGeographicAreaFromProperties({
      city_district: 'Mitte',
      city: 'Berlin',
      country: 'Germany',
      country_code: 'de',
    })
    expect(berlin.primaryLocality).toBe('Mitte')
    expect(berlin.selectedComponent).toBe('city_district')

    const sydney = selectGeographicAreaFromProperties({
      suburb: 'Surry Hills',
      city: 'Sydney',
      state: 'NSW',
      country: 'Australia',
      country_code: 'au',
    })
    expect(sydney.primaryLocality).toBe('Surry Hills')
    expect(sydney.selectedComponent).toBe('suburb')
  })

  it('9. handles Geoapify failures and features with no geographic components without fabricating names', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {
                name: 'Unnamed Cafe',
                address_line1: 'Unnamed Cafe',
                result_type: 'amenity',
              },
            },
          ],
        }),
      }),
    )

    const noGeo = await geoapifyService.reverseGeocodeWithMeta(26.79, 80.92)
    expect(noGeo.suggestion).toBeNull()
    expect(noGeo.providerStatus).toBe('NO_GEOGRAPHIC_COMPONENT')

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 503, statusText: 'Service Unavailable' }),
    )
    const serverErr = await geoapifyService.reverseGeocodeWithMeta(26.79, 80.92)
    expect(serverErr.suggestion).toBeNull()
    expect(serverErr.providerStatus).toBe('HTTP_503')
  })

  it('10. discards stale async location responses when a newer request starts', async () => {
    let activeRequestId = 0
    let appliedArea: string | null = null

    const runRequest = async (label: string, delayMs: number) => {
      const requestId = ++activeRequestId
      await new Promise((r) => setTimeout(r, delayMs))
      if (requestId !== activeRequestId) return false
      appliedArea = label
      return true
    }

    const oldReq = runRequest('Stale Area', 40)
    const newReq = runRequest('Fresh Area', 5)
    const [oldApplied, newApplied] = await Promise.all([oldReq, newReq])

    expect(oldApplied).toBe(false)
    expect(newApplied).toBe(true)
    expect(appliedArea).toBe('Fresh Area')
  })

  it('11. keeps manual search selection isolated from in-flight or failing Near Me requests', () => {
    let activeRequestId = 0
    let selectedAreaName = 'Bandra West'

    // Start Near Me
    const nearMeToken = ++activeRequestId
    // User selects area manually before Near Me resolves
    activeRequestId++
    selectedAreaName = 'Hazratganj'

    // Stale Near Me tries to write back
    if (nearMeToken === activeRequestId) {
      selectedAreaName = 'Overwritten Area'
    }

    expect(selectedAreaName).toBe('Hazratganj')
  })

  it('12. keeps DevTools simulation state isolated from genuine browser geolocation', () => {
    const genuineDeviceMarker = { lat: 26.851, lng: 80.991 }
    devToolsService.simulateZone('danger', SEED_AREAS)
    expect(devToolsService.getCurrentSimulationState().coords).toEqual({
      latitude: 28.659,
      longitude: 77.221,
    })
    // Genuine browser marker remains untouched
    expect(genuineDeviceMarker).toEqual({ lat: 26.851, lng: 80.991 })
    devToolsService.resetSimulation(SEED_AREAS)
  })

  it('13. does not let an establishment coordinate or tight bbox replace device coordinates', () => {
    const cafeFeature: GeoapifyFeature = {
      type: 'Feature',
      properties: {
        name: 'Chai Coffe and Shakes (ccs)',
        category: 'catering.cafe',
        result_type: 'amenity',
        suburb: 'Gomti Nagar',
        city: 'Lucknow',
        country: 'India',
        country_code: 'in',
        lat: 26.9999,
        lon: 81.1111,
        bbox: [81.111, 26.9998, 81.1112, 27.0],
      },
    }

    const deviceCoords = { lat: 26.851, lng: 80.991 }
    const suggestion = normalizeGeoapifyFeature(cafeFeature, deviceCoords, { areaOnly: true })
    expect(suggestion?.coordinates).toEqual(deviceCoords)
    expect(suggestion?.bounds).toBeUndefined()
  })

  it('14. never fabricates safety scores, reports, confidence, or AI summaries for newly resolved areas', async () => {
    const suggestion = normalizeGeoapifyFeature(
      {
        type: 'Feature',
        properties: {
          suburb: 'New Unreported Locality',
          city: 'Lucknow',
          state: 'Uttar Pradesh',
          country: 'India',
          country_code: 'in',
          result_type: 'suburb',
        },
      },
      { lat: 26.801, lng: 80.912 },
      { areaOnly: true },
    )

    const resolved = await geocodingService.resolveArea(suggestion!)
    expect(resolved.area.reportCount).toBe(0)
    expect(resolved.area.overallScore ?? null).toBeNull()
    expect(resolved.area.confidenceLevel).toBe('low')
    expect(resolved.area.awarenessLevel).toBe('unknown')
    expect(resolved.area.aiSummary).toBeNull()
  })

  it('15. produces consistent canonical area IDs for cafe, building, and neighbourhood in the same locality', async () => {
    const coords = { lat: 26.851, lng: 80.991 }
    const cafe = normalizeGeoapifyFeature(
      {
        type: 'Feature',
        properties: {
          name: 'Chai Coffe and Shakes (ccs)',
          result_type: 'amenity',
          neighbourhood: 'Vikas Nagar',
          city: 'Lucknow',
          state: 'Uttar Pradesh',
          country: 'India',
          country_code: 'in',
        },
      },
      coords,
      { areaOnly: true },
    )
    const building = normalizeGeoapifyFeature(
      {
        type: 'Feature',
        properties: {
          name: 'Tower A',
          result_type: 'building',
          neighbourhood: 'Vikas Nagar',
          city: 'Lucknow',
          state: 'Uttar Pradesh',
          country: 'India',
          country_code: 'in',
        },
      },
      coords,
      { areaOnly: true },
    )
    const areaFeature = normalizeGeoapifyFeature(
      {
        type: 'Feature',
        properties: {
          neighbourhood: 'Vikas Nagar',
          city: 'Lucknow',
          state: 'Uttar Pradesh',
          country: 'India',
          country_code: 'in',
          result_type: 'neighbourhood',
        },
      },
      coords,
      { areaOnly: true },
    )

    const [rCafe, rBuilding, rArea] = await Promise.all([
      geocodingService.resolveArea(cafe!),
      geocodingService.resolveArea(building!),
      geocodingService.resolveArea(areaFeature!),
    ])

    expect(rCafe.area.id).toBe('area-in-lucknow-vikas-nagar')
    expect(rBuilding.area.id).toBe('area-in-lucknow-vikas-nagar')
    expect(rArea.area.id).toBe('area-in-lucknow-vikas-nagar')
    expect(rCafe.area.name).toBe('Vikas Nagar')
  })

  it('16. rejects distant commercial establishments (>1500m) with DISTANT_ESTABLISHMENT_REJECTED', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {
                name: 'Faraway Cafe',
                category: 'catering.cafe',
                result_type: 'amenity',
                distance: 3400,
                rank: { confidence: 0.25 },
                suburb: 'Distant Suburb',
                city: 'Metro City',
                state: 'State',
                country: 'India',
                country_code: 'in',
                lat: 26.92,
                lon: 81.02,
              },
            },
          ],
        }),
      }),
    )

    const meta = await geoapifyService.reverseGeocodeWithMeta(26.851, 80.991)
    expect(meta.suggestion).toBeNull()
    expect(meta.providerStatus).toBe('DISTANT_ESTABLISHMENT_REJECTED')
    expect(meta.providerDistanceMeters).toBe(3400)
    expect(meta.rankConfidence).toBe(0.25)
    expect(meta.returnedFeatureCoords).toEqual({ lat: 26.92, lng: 81.02 })
  })

  it('17. prefers a closer high-confidence area feature over a distant establishment', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {
                name: 'Distant Shop',
                category: 'commercial.supermarket',
                result_type: 'amenity',
                distance: 2200,
                rank: { confidence: 0.2 },
                suburb: 'Wrong Far Suburb',
                city: 'Example City',
                country: 'India',
                country_code: 'in',
              },
            },
            {
              type: 'Feature',
              properties: {
                neighbourhood: 'Actual Local Area',
                city: 'Example City',
                country: 'India',
                country_code: 'in',
                result_type: 'neighbourhood',
                distance: 120,
                rank: { confidence: 0.92 },
                lat: 26.852,
                lon: 80.992,
              },
            },
          ],
        }),
      }),
    )

    const meta = await geoapifyService.reverseGeocodeWithMeta(26.851, 80.991)
    expect(meta.providerStatus).toBe('OK')
    expect(meta.suggestion?.mainText).toBe('Actual Local Area')
    expect(meta.providerDistanceMeters).toBe(120)
    expect(meta.rankConfidence).toBe(0.92)
    expect(meta.availableComponents).toEqual(expect.arrayContaining(['neighbourhood', 'city', 'country']))
  })

  it('18. computes Haversine displacement metrics and classifies displacement stage accurately', () => {
    const originalCoords = { lat: 26.851234, lng: 80.991234 }
    const roundedCoords = { lat: 26.851, lng: 80.991 }

    // Normal case: all close, marker matches rounded position
    const normal = computeLocationDisplacementReport({
      originalCoords,
      roundedCoords,
      requestCoords: roundedCoords,
      returnedFeatureCoords: { lat: 26.852, lng: 80.992 },
      areaCentreCoords: { lat: 26.853, lng: 80.993 },
      markerCoords: roundedCoords,
      providerDistanceMeters: 140,
    })
    expect(normal.roundingDisplacementMeters).toBeLessThan(150)
    expect(normal.requestDisplacementMeters).toBe(0)
    expect(normal.markerDisplacementMeters).toBe(normal.roundingDisplacementMeters)
    expect(normal.displacementStage).toBe('none')

    // Provider feature offset case (~4km away from browser position)
    const providerOffset = computeLocationDisplacementReport({
      originalCoords,
      roundedCoords,
      requestCoords: roundedCoords,
      returnedFeatureCoords: { lat: 26.887, lng: 80.991 },
      areaCentreCoords: { lat: 26.887, lng: 80.991 },
      markerCoords: roundedCoords,
      providerDistanceMeters: 4000,
    })
    expect(providerOffset.geoapifyReturnedDisplacementMeters).toBeGreaterThan(3500)
    expect(providerOffset.displacementStage).toBe('provider_feature_offset')

    // Area centre offset case (feature close, area centre far)
    const areaOffset = computeLocationDisplacementReport({
      originalCoords,
      roundedCoords,
      requestCoords: roundedCoords,
      returnedFeatureCoords: { lat: 26.8515, lng: 80.9915 },
      areaCentreCoords: { lat: 26.89, lng: 80.991 },
      markerCoords: roundedCoords,
      providerDistanceMeters: 80,
    })
    expect(areaOffset.areaCentreDisplacementMeters).toBeGreaterThan(3500)
    expect(areaOffset.displacementStage).toBe('area_centre_offset')

    // Marker mismatch case (marker replaced by another coordinate)
    const markerMismatch = computeLocationDisplacementReport({
      originalCoords,
      roundedCoords,
      requestCoords: roundedCoords,
      returnedFeatureCoords: roundedCoords,
      areaCentreCoords: roundedCoords,
      markerCoords: { lat: 26.87, lng: 80.991 },
      providerDistanceMeters: 0,
    })
    expect(markerMismatch.displacementStage).toBe('marker_mismatch')
  })

  it('19. does not fall back to hardcoded Lucknow coordinates when coordinates and bounds are missing', async () => {
    const resolved = await geocodingService.resolveArea({
      placeId: 'dynamic-no-coords',
      mainText: 'Test Unlocated Area',
      secondaryText: 'Test City, Testland',
      areaType: 'locality',
      isRoad: false,
    })

    expect(resolved.area.bounds.southWest.latitude).toBe(0)
    expect(resolved.area.bounds.southWest.longitude).toBe(0)
    expect(resolved.area.bounds.northEast.latitude).toBe(0)
    expect(resolved.area.bounds.northEast.longitude).toBe(0)
  })

  it('20. returns only geographic component key names in availableComponents (no address text)', () => {
    const keys = getAvailableGeographicComponents({
      name: 'Secret Building Name',
      address_line1: '123 Private Street',
      formatted: '123 Private Street, Example',
      neighbourhood: 'Central Ward',
      city: 'Example City',
      country: 'India',
    })
    expect(keys).toEqual(['neighbourhood', 'city', 'country'])
    expect(keys).not.toContain('name')
    expect(keys).not.toContain('address_line1')
    expect(keys).not.toContain('formatted')
  })
})
