import type { ChangelogQuery, ChangelogResponse } from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'

/** One page of what changed in Aurboda's releases, newest first. Public: no token needed. */
export const fetchChangelog = async (query: Partial<ChangelogQuery> = {}): Promise<ChangelogResponse> => {
  const response = await axios.get<ChangelogResponse>(`${API_URL}/changelog`, { params: query })
  return response.data
}
