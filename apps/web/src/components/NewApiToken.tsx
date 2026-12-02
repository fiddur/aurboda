import { useEffect, useState } from 'preact/hooks'

import './NewApiToken.css'

/** A just-created token's secret, shown this once with a copy button. */
export function NewApiToken({ token }: { token: string }) {
  const [copied, setCopied] = useState(false)

  useEffect(() => setCopied(false), [token])

  const copy = () => {
    navigator.clipboard.writeText(token).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  return (
    <div class="new-api-token">
      <div class="new-api-token-row">
        <input
          class="new-api-token-value"
          type="text"
          readOnly
          aria-label="New API token"
          value={token}
          onClick={(e) => (e.target as HTMLInputElement).select()}
        />
        <button type="button" class="new-api-token-copy" onClick={copy}>
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>
      <p class="new-api-token-note">Copy it now. It is not shown again.</p>
    </div>
  )
}
