import { type ConnectedApp, isOAuthScope } from '@aurboda/api-spec'

import { scopeLabels } from '../pages/OAuthAuthorize/request'
import { tokenAccessLabel } from './api-tokens'

/** What a connected app may do. An MCP client's access is said as that of an API token. */
export const connectedAppAccess = (scopes: ConnectedApp['scopes'], isAdmin: boolean): string => {
  const labels = scopeLabels(scopes?.filter(isOAuthScope) ?? [])
  return labels.length > 0 ? labels.join('. ') : tokenAccessLabel(scopes, isAdmin)
}

export const disconnectConfirmMessage = (name: string): string =>
  `Disconnect "${name}"? It stops working with your account at once, and has to ask you again to connect.`
