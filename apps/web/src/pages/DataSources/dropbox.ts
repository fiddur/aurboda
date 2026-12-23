/** Why a folder path the user typed would be refused, or null when the server takes it. */
export const dropboxFolderError = (input: string): string | null =>
  input.trim().startsWith('/') ? null : 'A Dropbox folder starts with /, e.g. /Apps/WahooFitness'
