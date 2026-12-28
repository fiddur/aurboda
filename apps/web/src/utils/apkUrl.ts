import type { AndroidApp } from '@aurboda/api-spec'

import { API_URL } from '../config'

const GITHUB_APK_URL = 'https://github.com/fiddur/aurboda/releases/latest/download/aurboda.apk'

/** Where to download the Android app: from this server, or from GitHub when it carries none. */
export const apkUrl = (carried: AndroidApp | null): string =>
  carried ? `${API_URL}/android/aurboda.apk` : GITHUB_APK_URL
