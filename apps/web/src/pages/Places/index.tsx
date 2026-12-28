import 'leaflet/dist/leaflet.css'
import './style.css'
import type { NamedLocation, UpdateNamedLocationBody } from '@aurboda/api-spec'

import { signal } from '@preact/signals'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { endOfDay, format, formatISO, startOfDay, subDays } from 'date-fns'
import L from 'leaflet'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'
import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import type { PlaceVisit, StoredDetectedLocation } from '../../state/api'

import { osmTileLayer } from '../../components/charts/osm-tile-layer'
import {
  addNamedLocation,
  apiErrorMessage,
  deleteNamedLocation,
  fetchNamedLocations,
  fetchPlaceVisits,
  fetchStoredDetectedLocations,
  promoteDetectedLocation,
  updateNamedLocation,
} from '../../state/api'
import { PLACE_SOURCE_COLORS } from '../../theme'
import { namedPlaceUpdateBody } from './namedPlaces'
import { NamedPlacesSection } from './NamedPlacesSection'

// Fix Leaflet default marker icon path issue with bundlers
// @ts-expect-error - Leaflet marker icon fix
delete L.Icon.Default.prototype._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
})

const selectedDate = signal(formatISO(new Date(), { representation: 'date' }))

// eslint-disable-next-line complexity -- TODO: extract modal + handlers into helpers
export const Places = () => {
  const queryClient = useQueryClient()
  const { query } = useLocation()
  const initialNameRef = useRef<string | null>(null)

  // On mount: apply URL params for date and name
  useEffect(() => {
    const params = new URLSearchParams(query)
    const dateParam = params.get('date')
    const nameParam = params.get('name')
    if (dateParam) selectedDate.value = dateParam
    if (nameParam) initialNameRef.current = nameParam
  }, [])

  const start = startOfDay(new Date(selectedDate.value))
  const end = endOfDay(new Date(selectedDate.value))

  const [selectedPlace, setSelectedPlace] = useState<PlaceVisit | StoredDetectedLocation | null>(null)
  const [namingLocation, setNamingLocation] = useState<{
    lat: number
    lon: number
    address?: string
    /** When set, the modal is in edit mode for an existing named location. */
    editingId?: string
    originalName?: string
  } | null>(null)
  const [nameInput, setNameInput] = useState('')
  const [autoCreateActivity, setAutoCreateActivity] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const mapRef = useRef<HTMLDivElement>(null)
  const leafletMapRef = useRef<L.Map | null>(null)
  const markerRef = useRef<L.Marker | null>(null)

  const placesQuery = useQuery({
    queryFn: () => fetchPlaceVisits(start, end),
    queryKey: ['placeVisits', selectedDate.value],
    staleTime: 5 * 60 * 1000,
  })

  const detectedQuery = useQuery({
    queryFn: fetchStoredDetectedLocations,
    queryKey: ['storedDetectedLocations'],
    staleTime: 5 * 60 * 1000,
  })

  const namedQuery = useQuery({
    queryFn: fetchNamedLocations,
    queryKey: ['namedLocations'],
    staleTime: 5 * 60 * 1000,
  })

  const showError = (fallback: string) => (err: unknown) => setActionError(apiErrorMessage(err, fallback))

  const invalidateAfterMutation = () => {
    setActionError(null)
    queryClient.invalidateQueries({ queryKey: ['namedLocations'] })
    queryClient.invalidateQueries({ queryKey: ['placeVisits'] })
    queryClient.invalidateQueries({ queryKey: ['storedDetectedLocations'] })
    setNamingLocation(null)
    setNameInput('')
    setAutoCreateActivity(false)
  }

  const promoteMutation = useMutation({
    mutationFn: promoteDetectedLocation,
    onError: showError('Could not name this place'),
    onSuccess: invalidateAfterMutation,
  })

  const addNamedMutation = useMutation({
    mutationFn: addNamedLocation,
    onError: showError('Could not name this place'),
    onSuccess: invalidateAfterMutation,
  })

  const updateNamedMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateNamedLocationBody }) =>
      updateNamedLocation(id, body),
    onError: showError('Could not save the named place'),
    onSuccess: invalidateAfterMutation,
  })

  const deleteNamedMutation = useMutation({
    mutationFn: deleteNamedLocation,
    onError: showError('Could not delete the named place'),
    onSuccess: invalidateAfterMutation,
  })

  // Auto-select place from URL param after data loads
  useEffect(() => {
    if (!initialNameRef.current || !placesQuery.data) return
    const match = placesQuery.data.find((p) => p.name === initialNameRef.current)
    if (match) {
      setSelectedPlace(match)
      initialNameRef.current = null
    }
  }, [placesQuery.data])

  useEffect(() => {
    if (!mapRef.current || leafletMapRef.current) return

    const map = L.map(mapRef.current, {
      center: [59.33, 18.07], // Default to Stockholm
      zoom: 13,
      zoomControl: true,
    })

    osmTileLayer().addTo(map)

    leafletMapRef.current = map

    return () => {
      map.remove()
      leafletMapRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = leafletMapRef.current
    if (!map) return

    if (selectedPlace && 'lat' in selectedPlace && selectedPlace.lat && selectedPlace.lon) {
      const latLng: L.LatLngExpression = [selectedPlace.lat, selectedPlace.lon]

      if (markerRef.current) {
        markerRef.current.remove()
      }

      const marker = L.marker(latLng).addTo(map)
      // Leaflet renders a string popup as HTML, so the name goes in as an element's text.
      const popupContent = document.createElement('span')
      popupContent.textContent = 'name' in selectedPlace ? selectedPlace.name : 'Selected Location'
      marker.bindPopup(popupContent).openPopup()
      markerRef.current = marker

      map.setView(latLng, 15)
    }
  }, [selectedPlace])

  useEffect(() => {
    const map = leafletMapRef.current
    if (!map) return

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize()
    })

    if (mapRef.current) {
      resizeObserver.observe(mapRef.current)
    }

    return () => resizeObserver.disconnect()
  }, [])

  const updateDate = (newDate: string) => {
    selectedDate.value = newDate
    const params = new URLSearchParams(window.location.search)
    params.set('date', newDate)
    history.replaceState(null, '', `${window.location.pathname}?${params}`)
  }

  const handleDateChange = (e: Event) => {
    const target = e.target as HTMLInputElement
    updateDate(target.value)
  }

  const handlePreviousDay = () => {
    updateDate(formatISO(subDays(new Date(selectedDate.value), 1), { representation: 'date' }))
  }

  const handleNextDay = () => {
    const next = new Date(selectedDate.value)
    next.setDate(next.getDate() + 1)
    updateDate(formatISO(next, { representation: 'date' }))
  }

  const openEditModal = (named: NamedLocation) => {
    setActionError(null)
    setNamingLocation({ editingId: named.id, lat: named.lat, lon: named.lon, originalName: named.name })
    setNameInput(named.name)
    setAutoCreateActivity(named.auto_create_activity ?? false)
  }

  const handleDeleteNamed = (named: NamedLocation) => {
    if (!confirm(`Delete the named place "${named.name}"?`)) return
    setActionError(null)
    deleteNamedMutation.mutate(named.id)
  }

  const handlePlaceClick = (place: PlaceVisit) => {
    setSelectedPlace(place)
    if (place.source === 'named') {
      const named = namedQuery.data?.find((nl) => nl.name === place.name)
      if (named) openEditModal(named)
      return
    }
    if ((place.source === 'detected' || place.source === 'unknown') && place.lat && place.lon) {
      setActionError(null)
      setNamingLocation({ address: place.address, lat: place.lat, lon: place.lon })
      setNameInput(place.address || '')
      setAutoCreateActivity(false)
    }
  }

  const handleSave = () => {
    if (!namingLocation || !nameInput.trim()) return

    if (namingLocation.editingId) {
      updateNamedMutation.mutate({
        body: namedPlaceUpdateBody(namingLocation.originalName ?? '', {
          auto_create_activity: autoCreateActivity,
          name: nameInput,
        }),
        id: namingLocation.editingId,
      })
      return
    }

    const placeSource = selectedPlace && 'source' in selectedPlace ? selectedPlace.source : null
    if (placeSource === 'detected') {
      promoteMutation.mutate(
        {
          lat: namingLocation.lat,
          lon: namingLocation.lon,
          name: nameInput.trim(),
        },
        {
          onSuccess: (created) => {
            // PromoteDetectedLocation body doesn't carry the flag — if the
            // user opted in, follow up with a PATCH to set it on the new row.
            if (autoCreateActivity) {
              updateNamedMutation.mutate({
                body: { auto_create_activity: true },
                id: created.id!,
              })
            }
          },
        },
      )
    } else {
      addNamedMutation.mutate({
        auto_create_activity: autoCreateActivity,
        lat: namingLocation.lat,
        lon: namingLocation.lon,
        name: nameInput.trim(),
      })
    }
  }

  const closeModal = () => {
    setActionError(null)
    setNamingLocation(null)
    setNameInput('')
    setAutoCreateActivity(false)
  }

  useEffect(() => {
    if (!namingLocation) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeModal()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [namingLocation])

  const isLoading = placesQuery.isLoading || detectedQuery.isLoading || namedQuery.isLoading
  const hasError = placesQuery.isError || detectedQuery.isError || namedQuery.isError
  const places = placesQuery.data || []

  // Calculate transit periods between stays
  const placesWithTransit = places.reduce<
    (PlaceVisit | { type: 'transit'; start_time: Date; end_time: Date })[]
  >((acc, place, index) => {
    if (index > 0) {
      const prevPlace = places[index - 1]
      const transitStart = prevPlace.end_time
      const transitEnd = place.start_time
      const transitDuration = (transitEnd.getTime() - transitStart.getTime()) / (1000 * 60)

      // Only show transit if there's a gap of more than 1 minute
      if (transitDuration > 1) {
        acc.push({ end_time: transitEnd, start_time: transitStart, type: 'transit' })
      }
    }
    acc.push(place)
    return acc
  }, [])

  const getSourceColor = (source: string): string =>
    PLACE_SOURCE_COLORS[source] ?? PLACE_SOURCE_COLORS.unknown

  const isPending = promoteMutation.isPending || addNamedMutation.isPending || updateNamedMutation.isPending

  return (
    <div class="page page--full places-page">
      <div class="places-header">
        <h1>Places</h1>
        <div class="date-nav">
          <button onClick={handlePreviousDay}>&lt;</button>
          <input type="date" value={selectedDate.value} onChange={handleDateChange} />
          <button onClick={handleNextDay}>&gt;</button>
        </div>
      </div>

      {isLoading && <div class="loading">Loading...</div>}
      {hasError && <div class="error">Error loading data</div>}
      {actionError && !namingLocation && (
        <div class="error" role="alert">
          {actionError}
        </div>
      )}

      <div class="places-content">
        <div class="places-list">
          <div class="places-list-scroll">
            {placesWithTransit.length === 0 && !isLoading && (
              <div style={{ color: 'var(--gray-500)', padding: '1rem' }}>No places visited on this day</div>
            )}

            {placesWithTransit.map((item, index) => {
              if ('type' in item && item.type === 'transit') {
                return (
                  <div key={`transit-${index}`} class="transit-item">
                    {format(item.start_time, 'HH:mm')} - {format(item.end_time, 'HH:mm')} Transit
                  </div>
                )
              }

              const place = item as PlaceVisit
              const isSelected = selectedPlace === place
              const isUnnamed = place.source === 'detected' || place.source === 'unknown'

              return (
                <div
                  key={`place-${index}`}
                  class={`place-item ${isSelected ? 'selected' : ''}`}
                  onClick={() => handlePlaceClick(place)}
                  style={{ borderLeft: `3px solid ${getSourceColor(place.source)}` }}
                >
                  <div class="place-item-header">
                    <span class="place-time">
                      {format(place.start_time, 'HH:mm')} - {format(place.end_time, 'HH:mm')}
                    </span>
                    <span class={`place-name ${isUnnamed ? 'unnamed' : ''}`}>
                      {place.name}
                      {isUnnamed && place.lat && place.lon && ' (click to name)'}
                    </span>
                  </div>
                  {place.address && place.source !== 'named' && (
                    <div class="place-address">{place.address}</div>
                  )}
                  <div class="place-duration">{place.duration} min</div>
                </div>
              )
            })}

            {namedQuery.data && (
              <NamedPlacesSection
                locations={namedQuery.data}
                deleting={deleteNamedMutation.isPending}
                onEdit={openEditModal}
                onDelete={handleDeleteNamed}
              />
            )}
          </div>

          <div class="places-list-footer">
            <span style={{ color: PLACE_SOURCE_COLORS.named }}>Named</span> |{' '}
            <span style={{ color: PLACE_SOURCE_COLORS.detected }}>Detected</span> |{' '}
            <span style={{ color: PLACE_SOURCE_COLORS.owntracks }}>OwnTracks</span> |{' '}
            <span style={{ color: PLACE_SOURCE_COLORS.home_assistant }}>Home Assistant</span> |{' '}
            <span style={{ color: PLACE_SOURCE_COLORS.unknown }}>Unknown</span>
          </div>
        </div>

        <div class="map-container">
          <div ref={mapRef} style={{ height: '100%', width: '100%' }} />
        </div>
      </div>

      {namingLocation && (
        <div class="modal-overlay" onClick={closeModal}>
          <div class="modal-content" onClick={(e) => e.stopPropagation()}>
            <h3>{namingLocation.editingId ? 'Edit named location' : 'Name this location'}</h3>

            {namingLocation.address && <div class="modal-address">Address: {namingLocation.address}</div>}

            <div class="modal-field">
              <label>Location name:</label>
              <input
                type="text"
                value={nameInput}
                onInput={(e) => setNameInput((e.target as HTMLInputElement).value)}
                placeholder="e.g., Home, Office, Gym"
                autofocus
              />
            </div>

            <div class="modal-field">
              <label class="modal-checkbox-label">
                <input
                  type="checkbox"
                  checked={autoCreateActivity}
                  onChange={(e) => setAutoCreateActivity((e.target as HTMLInputElement).checked)}
                />
                Create activities for visits to this location
              </label>
              <div class="modal-hint">
                When on, each visit detected here is recorded as a <code>location_visit</code> activity so it
                shows up in your timeline and correlations.
              </div>
            </div>

            {actionError && (
              <div class="error" role="alert">
                {actionError}
              </div>
            )}

            <div class="modal-actions">
              <button onClick={closeModal}>Cancel</button>
              <button class="btn-primary" onClick={handleSave} disabled={!nameInput.trim() || isPending}>
                {isPending ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
