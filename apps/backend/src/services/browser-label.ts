const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\b(?:OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
]

const SYSTEMS: [RegExp, string][] = [
  [/\bAndroid\b/, 'Android'],
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
]

const firstMatch = (value: string, table: [RegExp, string][]): string | undefined =>
  table.find(([pattern]) => pattern.test(value))?.[1]

/** "Firefox on Android", "Chrome on Windows", or "Browser" when the user agent says nothing usable. */
export const browserLabel = (userAgent: string | null | undefined): string => {
  if (!userAgent) return 'Browser'
  const browser = firstMatch(userAgent, BROWSERS) ?? 'Browser'
  const system = firstMatch(userAgent, SYSTEMS)
  return system ? `${browser} on ${system}` : browser
}
