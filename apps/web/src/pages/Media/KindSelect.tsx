import type { MediaKind } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { apiErrorMessage, fetchMediaArtistKinds, setMediaArtistKind } from '../../state/api'
import { auth } from '../../state/auth'
import { automaticLabel, MEDIA_KIND_LABELS } from './mediaView'

const KIND_CHOICES: MediaKind[] = ['music', 'spoken', 'video']
const AUTOMATIC = ''

const INVALIDATED_PREFIXES = new Set(['media-summary', 'media-artist-kinds', 'media-plays-latest'])

export const useMediaArtistKinds = () =>
  useQuery({
    enabled: Boolean(auth.value.token),
    queryFn: fetchMediaArtistKinds,
    queryKey: ['media-artist-kinds'],
  })

export const KindSelect = ({
  artist,
  value,
  effective,
  label,
  showLabel = false,
}: {
  artist: string
  value: MediaKind | null
  effective: MediaKind | null | undefined
  label: string
  showLabel?: boolean
}) => {
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: (kind: MediaKind | null) => setMediaArtistKind(artist, kind),
    onSuccess: () =>
      queryClient.invalidateQueries({
        predicate: (query) => INVALIDATED_PREFIXES.has(String(query.queryKey[0])),
      }),
  })
  const select = (
    <select
      aria-label={showLabel ? undefined : label}
      value={value ?? AUTOMATIC}
      disabled={save.isPending}
      onChange={(e) => {
        const picked = (e.target as HTMLSelectElement).value
        save.mutate(picked === AUTOMATIC ? null : (picked as MediaKind))
      }}
    >
      <option value={AUTOMATIC}>{value === null ? automaticLabel(effective) : 'Automatic'}</option>
      {KIND_CHOICES.map((kind) => (
        <option key={kind} value={kind}>
          {MEDIA_KIND_LABELS[kind]}
        </option>
      ))}
    </select>
  )
  return (
    <span class="media-kind-select">
      {showLabel ? (
        <label class="media-kind-field">
          <span class="media-kind-field-label">{label}</span>
          {select}
        </label>
      ) : (
        select
      )}
      {save.isError && <span class="error">{apiErrorMessage(save.error, 'Could not save the kind.')}</span>}
    </span>
  )
}
