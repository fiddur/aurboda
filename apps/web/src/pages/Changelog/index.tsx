import type { ChangelogResponse } from '@aurboda/api-spec'
import type { InfiniteData } from '@tanstack/react-query'

import { useInfiniteQuery } from '@tanstack/react-query'
import { useEffect } from 'preact/hooks'

import { HelpTabs } from '../../components/HelpTabs'
import '../../components/StaticPage.css'
import { fetchChangelog } from '../../state/api'
import { ensureStatusLoaded, serverVersion } from '../../state/auth'
import { versionLink } from '../Help/help-links'
import { releaseDateLabel, releasesOfPages, titleSentence } from './changelog'
import './style.css'

export function Changelog() {
  useEffect(() => {
    ensureStatusLoaded()
  }, [])

  const releasesQuery = useInfiniteQuery<
    ChangelogResponse,
    Error,
    InfiniteData<ChangelogResponse>,
    readonly string[],
    string | undefined
  >({
    getNextPageParam: (lastPage) => lastPage.next_before ?? undefined,
    initialPageParam: undefined,
    queryFn: ({ pageParam }) => fetchChangelog(pageParam == null ? {} : { before: pageParam }),
    queryKey: ['changelog'],
    staleTime: 5 * 60 * 1000,
  })

  const version = serverVersion.value
  const versionHref = version ? versionLink(version) : undefined
  const releases = releasesOfPages(releasesQuery.data?.pages ?? [])

  return (
    <div class="page static-page changelog">
      <HelpTabs />
      <h1>What's new</h1>
      <p>
        What changed in each release of Aurboda, newest first.
        {version && (
          <>
            {' '}
            This server runs Aurboda{' '}
            {versionHref ? (
              <a href={versionHref.href} target="_blank" rel="noopener noreferrer">
                {versionHref.label}
              </a>
            ) : (
              version
            )}
            .
          </>
        )}
      </p>

      {releasesQuery.isLoading ? (
        <p class="changelog-muted">Loading…</p>
      ) : releasesQuery.isError ? (
        <p class="changelog-muted">The changelog could not be loaded. Try again later.</p>
      ) : releases.length === 0 ? (
        <p class="changelog-muted">Nothing has been written down yet.</p>
      ) : (
        releases.map((release) => (
          <section key={release.id} class="changelog-release">
            <h2 id={release.id}>{releaseDateLabel(release.date)}</h2>
            <ul>
              {release.items.map((item) => (
                <li key={item.title}>
                  <strong>{titleSentence(item.title)}</strong>
                  {item.text && <> {item.text}</>}
                  {item.link && (
                    <>
                      {' '}
                      <a href={item.link} target="_blank" rel="noopener noreferrer">
                        Read more
                      </a>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      {releasesQuery.hasNextPage && (
        <button
          type="button"
          class="btn-secondary changelog-more"
          onClick={() => releasesQuery.fetchNextPage()}
          disabled={releasesQuery.isFetchingNextPage}
        >
          {releasesQuery.isFetchingNextPage ? 'Loading…' : 'Show older'}
        </button>
      )}
    </div>
  )
}
