import type { JSX } from 'preact'

import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'

import type { ActivityTypeDefinition } from '../state/api'

import { fetchActivityTypeCatalog, fetchActivityTypeDefinitions } from '../state/api'
import { toDisplayName } from '../utils/displayName'
import { withCatalogTypes } from './activityTypeCatalog'
import { IconPreview } from './IconPreview'
import { matchActivityTypes } from './picker-match'
import './MetricPicker.css'

interface ActivityTypePickerProps {
  value: string
  onChange: (activityType: string) => void
  placeholder?: string
  includeCatalog?: boolean
  id?: string
  invalid?: boolean
  /** Offer to create a type with a name that is not known. */
  allowCreate?: boolean
}

function DropdownItems({
  flatList,
  catalogNames,
  isNewType,
  snakeInput,
  highlightedIndex,
  value,
  isLoading,
  userEditing,
  onSelect,
  onHighlight,
}: {
  flatList: ActivityTypeDefinition[]
  catalogNames: Set<string>
  isNewType: boolean
  snakeInput: string
  highlightedIndex: number
  value: string
  isLoading: boolean
  userEditing: boolean
  onSelect: (name: string) => void
  onHighlight: (idx: number) => void
}): JSX.Element {
  const totalItems = flatList.length + (isNewType ? 1 : 0)
  return (
    <ul class="metric-picker-dropdown">
      {isLoading && (
        <li class="metric-picker-option">
          <span class="metric-option-label">Loading activity types...</span>
        </li>
      )}
      {flatList.map((def, idx) => (
        <li
          key={def.name}
          class={`metric-picker-option ${idx === highlightedIndex ? 'highlighted' : ''} ${def.name === value ? 'selected' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault()
            onSelect(def.name)
          }}
          onMouseEnter={() => onHighlight(idx)}
        >
          <span class="metric-option-label">
            {def.icon && <IconPreview icon={def.icon} size={20} />}
            {def.display_name || toDisplayName(def.name)}
          </span>
          {catalogNames.has(def.name) ? (
            <span class="metric-option-key">built-in</span>
          ) : (
            def.display_category !== 'other' && <span class="metric-option-key">{def.display_category}</span>
          )}
        </li>
      ))}
      {isNewType && (
        <li
          class={`metric-picker-option ${highlightedIndex === flatList.length ? 'highlighted' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault()
            onSelect(snakeInput)
          }}
          onMouseEnter={() => onHighlight(flatList.length)}
        >
          <span class="metric-option-label">Create "{toDisplayName(snakeInput)}"</span>
          <span class="metric-option-key">{snakeInput}</span>
        </li>
      )}
      {!isLoading && totalItems === 0 && userEditing && (
        <li class="metric-picker-option">
          <span class="metric-option-label">No matching types</span>
        </li>
      )}
    </ul>
  )
}

const displayNameOf = (types: { display_name: string; name: string }[], name: string): string =>
  name && (types.find((t) => t.name === name)?.display_name ?? toDisplayName(name))

export function ActivityTypePicker({
  value,
  onChange,
  placeholder = 'Search or type new...',
  includeCatalog = false,
  id,
  invalid = false,
  allowCreate = true,
}: ActivityTypePickerProps) {
  const [inputValue, setInputValue] = useState('')
  const [isOpen, setIsOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const [userEditing, setUserEditing] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const { data: typeDefs, isLoading } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 30 * 60 * 1000,
  })

  const { data: catalog, isLoading: catalogLoading } = useQuery({
    enabled: includeCatalog,
    queryFn: fetchActivityTypeCatalog,
    queryKey: ['activityTypeCatalog'],
    staleTime: 30 * 60 * 1000,
  })

  const merged = useMemo(
    () => withCatalogTypes(typeDefs ?? [], includeCatalog ? (catalog?.entries ?? []) : []),
    [typeDefs, catalog, includeCatalog],
  )
  const allDefs = useMemo(() => merged.map((m) => m.def), [merged])
  const catalogNames = useMemo(
    () => new Set(merged.filter((m) => m.fromCatalog).map((m) => m.def.name)),
    [merged],
  )
  const {
    filtered,
    isNewType: isUnknown,
    snakeInput,
  } = matchActivityTypes(allDefs, inputValue, isLoading || (includeCatalog && catalogLoading))

  const isNewType = allowCreate && isUnknown
  const totalItems = filtered.length + (isNewType ? 1 : 0)

  useEffect(() => {
    setHighlightedIndex(0)
  }, [inputValue])

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false)
        setInputValue('')
        setUserEditing(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const select = (typeName: string) => {
    onChange(typeName)
    setInputValue('')
    setIsOpen(false)
    setUserEditing(false)
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIsOpen(true)
      setHighlightedIndex((i) => Math.min(i + 1, totalItems - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlightedIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter' && isOpen && (totalItems > 0 || inputValue.trim())) {
      e.preventDefault()
      if (highlightedIndex < filtered.length) {
        select(filtered[highlightedIndex].name)
      } else if (isNewType) {
        select(snakeInput)
      }
    } else if (e.key === 'Escape') {
      if (isOpen) {
        e.stopPropagation()
        e.preventDefault()
      }
      setIsOpen(false)
      setInputValue('')
      setUserEditing(false)
    }
  }

  const shownValue = userEditing ? inputValue : displayNameOf(allDefs, value)

  return (
    <div class="metric-picker" ref={containerRef}>
      <input
        type="text"
        id={id}
        class={`metric-picker-input${invalid ? ' metric-picker-input--invalid' : ''}`}
        aria-invalid={invalid || undefined}
        value={shownValue}
        onInput={(e) => {
          setInputValue((e.target as HTMLInputElement).value)
          setUserEditing(true)
          setIsOpen(true)
        }}
        onFocus={() => {
          if (!value) setIsOpen(true)
        }}
        onClick={() => {
          setInputValue('')
          setUserEditing(true)
          setIsOpen(true)
        }}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
      />
      {isOpen && (
        <DropdownItems
          flatList={filtered}
          catalogNames={catalogNames}
          isNewType={isNewType}
          snakeInput={snakeInput}
          highlightedIndex={highlightedIndex}
          value={value}
          isLoading={isLoading}
          userEditing={userEditing}
          onSelect={select}
          onHighlight={setHighlightedIndex}
        />
      )}
    </div>
  )
}
