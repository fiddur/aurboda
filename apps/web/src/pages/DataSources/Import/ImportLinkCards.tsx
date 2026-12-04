import { auth } from '../../../state/auth'
import { visibleImportLinks } from './importLinks'

export function ImportLinkCards() {
  return (
    <>
      {visibleImportLinks(auth.value.is_admin === true).map((link) => (
        <a key={link.id} href={link.href} class="source-card">
          <div class="source-card-header">
            <h3>{link.name}</h3>
          </div>
          <p class="source-status-text">{link.description}</p>
        </a>
      ))}
    </>
  )
}
