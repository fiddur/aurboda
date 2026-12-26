import type { ConnectedApp } from '@aurboda/api-spec'

import { scopeLabels } from '../pages/OAuthAuthorize/request'

/** What a connected app may do; an MCP client has no scopes and may use all the account's data. */
export const connectedAppAccess = (scopes: ConnectedApp['scopes']): string =>
  scopes === null ? 'Read and change all your data' : scopeLabels(scopes).join('. ')

export const disconnectConfirmMessage = (name: string): string =>
  `Disconnect "${name}"? It stops working with your account at once, and has to ask you again to connect.`
