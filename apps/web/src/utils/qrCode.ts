import type { EncodeHintType as Hint } from '@zxing/library'

export const QR_QUIET_ZONE = 4

/** The QR code's modules, `true` for dark, without a quiet zone. */
export const qrMatrix = async (text: string): Promise<boolean[][]> => {
  const { BarcodeFormat, EncodeHintType, QRCodeWriter } = await import('@zxing/library')
  const hints = new Map<Hint, unknown>([
    [EncodeHintType.ERROR_CORRECTION, 'M'],
    [EncodeHintType.MARGIN, 0],
  ])
  const bits = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, hints)
  return Array.from({ length: bits.getHeight() }, (_, y) =>
    Array.from({ length: bits.getWidth() }, (_cell, x) => bits.get(x, y)),
  )
}

/** One SVG path of unit squares for the dark modules, offset by the quiet zone. */
export const qrPath = (matrix: boolean[][], quietZone = QR_QUIET_ZONE): string =>
  matrix
    .flatMap((row, y) =>
      row.flatMap((dark, x) => (dark ? [`M${x + quietZone} ${y + quietZone}h1v1h-1z`] : [])),
    )
    .join('')
