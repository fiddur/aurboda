import { useMutation } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { API_URL } from '../config'
import { apiTokenErrorMessage, createApiToken } from '../state/api'
import {
  absoluteApiUrl,
  detectInstallOs,
  type InstallOs,
  installCommand,
  installOses,
  maskedInstallCommand,
} from './activitywatch-install'
import { useCopyLink } from './ShareControls'
import './ActivityWatchInstall.css'

interface Props {
  manualHref: string
}

const initialOs = (): InstallOs =>
  typeof navigator === 'undefined' ? 'linux' : detectInstallOs(navigator.userAgent, navigator.platform ?? '')

/** OS tabs and the one-line ActivityWatch installer command, with the user's key fetched on request. */
export function ActivityWatchInstall({ manualHref }: Props) {
  const [os, setOs] = useState<InstallOs>(initialOs)
  const [browser, setBrowser] = useState(false)
  const createTokenMut = useMutation({
    mutationFn: () => createApiToken({ name: 'ActivityWatch', scopes: ['source:activitywatch'] }),
  })
  const token = createTokenMut.data?.token
  const apiUrl = absoluteApiUrl(API_URL, window.location.origin)
  const { copied, copy } = useCopyLink(
    token ? installCommand(os, apiUrl, token, browser) : '',
    'Copy this command:',
  )

  return (
    <div class="aw-install">
      <div class="aw-install-tabs" role="tablist" aria-label="Operating system">
        {installOses.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={os === option.id}
            class={`aw-install-tab${os === option.id ? ' active' : ''}`}
            onClick={() => setOs(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>

      <label class="aw-install-option">
        <input
          type="checkbox"
          checked={browser}
          onChange={(e) => setBrowser((e.target as HTMLInputElement).checked)}
        />
        Include browser tabs
      </label>
      <p class="aw-install-note">
        Also sends the site and page path of the active tab. Needs the ActivityWatch browser extension.
        Private tabs are never sent.
      </p>

      <div class="aw-install-box">
        {token ? (
          <>
            <code class="aw-install-command">{maskedInstallCommand(os, apiUrl, token, browser)}</code>
            <button type="button" class="aw-install-copy" onClick={copy}>
              {copied ? 'Copied!' : 'Copy'}
            </button>
          </>
        ) : (
          <button
            type="button"
            class="aw-install-reveal"
            onClick={() => createTokenMut.mutate()}
            disabled={createTokenMut.isPending}
          >
            {createTokenMut.isPending ? 'Creating your key…' : 'Show my command'}
          </button>
        )}
      </div>

      {createTokenMut.isError && (
        <p class="aw-install-error">
          {apiTokenErrorMessage(createTokenMut.error, 'Could not create your key. Try again.')}
        </p>
      )}
      <p class="aw-install-note">
        {os === 'windows'
          ? 'Paste it into PowerShell.'
          : `Paste it into a terminal${os === 'mac' ? ' (Terminal app)' : ''}.`}{' '}
        The command contains your personal key; don't share it.
      </p>
      <a class="aw-install-manual" href={manualHref}>
        Prefer to do it by hand?
      </a>
    </div>
  )
}
