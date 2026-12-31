import type {
  AddRecipeSiteBody,
  BaseResponse,
  CompleteOAuthBody,
  ConnectRecipeSiteResponse,
  RecipeSearch,
  RecipeSearchResponse,
  RecipeSite,
  RecipeSiteResponse,
  RecipeSitesResponse,
  RecipeSiteSuggestion,
  RecipeSiteSuggestionsResponse,
  UpdateRecipeSiteBody,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'
import { apiErrorMessage } from './feed'

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

/** Rejects with the server's own sentence when there is one. */
const siteFrom = async (
  request: () => Promise<{ data: RecipeSiteResponse }>,
  fallback: string,
): Promise<RecipeSite> => {
  try {
    const { data } = await request()
    if (data.data) return data.data
  } catch (error) {
    throw new Error(apiErrorMessage(error, fallback), { cause: error })
  }
  throw new Error(fallback)
}

export const fetchRecipeSitesApi = async (): Promise<RecipeSite[]> => {
  const response = await axios.get<RecipeSitesResponse>(`${API_URL}/recipe-sites`, { headers: authHeaders() })
  return response.data.data ?? []
}

export const fetchRecipeSiteSuggestionsApi = async (): Promise<RecipeSiteSuggestion[]> => {
  const response = await axios.get<RecipeSiteSuggestionsResponse>(`${API_URL}/recipe-sites/suggestions`, {
    headers: authHeaders(),
  })
  return response.data.data ?? []
}

/** Answers the site as it is when it is already listed. */
export const addRecipeSiteApi = (url: string): Promise<RecipeSite> => {
  const body: AddRecipeSiteBody = { url }
  return siteFrom(
    () => axios.post<RecipeSiteResponse>(`${API_URL}/recipe-sites`, body, { headers: authHeaders() }),
    'The site could not be added. Try again in a moment.',
  )
}

export const updateRecipeSiteApi = (id: string, body: UpdateRecipeSiteBody): Promise<RecipeSite> =>
  siteFrom(
    () =>
      axios.patch<RecipeSiteResponse>(`${API_URL}/recipe-sites/${encodeURIComponent(id)}`, body, {
        headers: authHeaders(),
      }),
    'The site could not be changed. Try again in a moment.',
  )

export const removeRecipeSiteApi = async (id: string): Promise<void> => {
  try {
    await axios.delete<BaseResponse>(`${API_URL}/recipe-sites/${encodeURIComponent(id)}`, {
      headers: authHeaders(),
    })
  } catch (error) {
    throw new Error(apiErrorMessage(error, 'The site could not be removed. Try again in a moment.'), {
      cause: error,
    })
  }
}

/** Answers the collection's approval page to send the browser to. */
export const connectRecipeSiteApi = async (id: string): Promise<string> => {
  const fallback = 'The sign-in could not be started. Try again in a moment.'
  try {
    const { data } = await axios.post<ConnectRecipeSiteResponse>(
      `${API_URL}/recipe-sites/${encodeURIComponent(id)}/connect`,
      {},
      { headers: authHeaders() },
    )
    if (data.data) return data.data.authorize_url
  } catch (error) {
    throw new Error(apiErrorMessage(error, fallback), { cause: error })
  }
  throw new Error(fallback)
}

/** Finishes a sign-in the collection's answer handed to the page, as the signed-in user. */
export const completeRecipeSiteSignInApi = (code: string, state: string): Promise<RecipeSite> => {
  const body: CompleteOAuthBody = { code, state }
  return siteFrom(
    () =>
      axios.post<RecipeSiteResponse>(`${API_URL}/recipe-sites/oauth/complete`, body, {
        headers: authHeaders(),
      }),
    'The sign-in could not be finished. Start it again.',
  )
}

export const disconnectRecipeSiteApi = (id: string): Promise<RecipeSite> =>
  siteFrom(
    () =>
      axios.post<RecipeSiteResponse>(
        `${API_URL}/recipe-sites/${encodeURIComponent(id)}/disconnect`,
        {},
        { headers: authHeaders() },
      ),
    'You could not be signed out. Try again in a moment.',
  )

export const searchRecipeSitesApi = async (q: string): Promise<RecipeSearch> => {
  const response = await axios.get<RecipeSearchResponse>(`${API_URL}/recipe-sites/search`, {
    headers: authHeaders(),
    params: { q },
  })
  return response.data.data ?? { sites: [] }
}
