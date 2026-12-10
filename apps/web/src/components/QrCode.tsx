import { useEffect, useState } from 'preact/hooks'

import { QR_QUIET_ZONE, qrMatrix, qrPath } from '../utils/qrCode'
import './QrCode.scss'

/** Dark on light whatever the theme: a QR code must stay so to scan. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const [matrix, setMatrix] = useState<boolean[][] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let current = true
    setMatrix(null)
    setFailed(false)
    qrMatrix(text).then(
      (result) => current && setMatrix(result),
      () => current && setFailed(true),
    )
    return () => {
      current = false
    }
  }, [text])

  if (failed) return <p class="qr-code-error">The QR code could not be drawn. Use the link instead.</p>
  if (!matrix) return <div class="qr-code qr-code--loading" aria-busy="true" />

  const size = matrix.length + QR_QUIET_ZONE * 2
  return (
    <svg
      class="qr-code"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shape-rendering="crispEdges"
    >
      <rect class="qr-code-light" width={size} height={size} />
      <path class="qr-code-dark" d={qrPath(matrix)} />
    </svg>
  )
}
