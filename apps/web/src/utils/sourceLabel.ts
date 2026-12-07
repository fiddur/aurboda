/** A data source as shown, e.g. `health_connect` → "Health Connect". */
export const formatSourceLabel = (source: string): string =>
  source.replaceAll('_', ' ').replaceAll(/\b\w/g, (c) => c.toUpperCase())
