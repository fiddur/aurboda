import type { ZodOpenApiOperationObject, ZodOpenApiPathsObject, ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

import {
  quantChallengeDocumentSchema,
  quantChallengeEntrySchema,
  quantChallengeJoinBodySchema,
  quantChallengeJoinResponseSchema,
  quantChallengeLeaveBodySchema,
  quantChallengeLeaveResponseSchema,
  quantChallengeListQuerySchema,
  quantChallengeListSchema,
  quantErrorSchema,
  quantStandingsSchema,
} from '../schemas/challenges-quantpub.ts'
import {
  challengeDataResponseSchema,
  publicChallengeResponseSchema,
  registerChallengeMemberBodySchema,
} from '../schemas/challenges.ts'
import { baseResponseSchemaMeta } from '../schemas/common.ts'
import {
  feedPostResponseSchema,
  feedPostsResponseSchema,
  feedPostStructuredResponseSchema,
  officialFeedQuerySchema,
  officialFeedResponseSchema,
  publicPostsQuerySchema,
  publicSeriesQuerySchema,
  publicSeriesResponseSchema,
} from '../schemas/feed.ts'
import { publicSharedExerciseResponseSchema } from '../schemas/shared-exercises.ts'
import { oembedLinkSchema, oembedQuerySchema } from '../schemas/site.ts'
import {
  publicDashboardQuerySchema,
  publicProfileResponseSchema,
  publicSharedDashboardResponseSchema,
} from '../schemas/social.ts'
import { errorResponse, errorResponseSchema, SITE_ROOT_SERVERS } from './responses.ts'

const binary = z.string().meta({ format: 'binary' })

const usernamePath = z.object({ username: z.string().meta({ description: 'Username' }) })
const challengePath = usernamePath.extend({
  slug: z.string().meta({ description: 'Challenge slug' }),
})
const postPath = usernamePath.extend({ postId: z.string().uuid().meta({ description: 'Feed post ID' }) })
const blockPath = postPath.extend({
  index: z.coerce.number().int().min(0).meta({ description: "The block's position in the article, from 0" }),
})
const tokenPath = usernamePath.extend({
  token: z.string().meta({ description: 'The entry’s capability token, from its URL' }),
})

const capabilityQuery = z.object({
  token: z.string().optional().meta({
    description: "A followers-only post's capability token, from the Note delivered to its followers",
  }),
})

const quantError = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: quantErrorSchema } },
  description,
})

const atom = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/atom+xml': { schema: z.string() } },
  description,
})

const textNotFound: ZodOpenApiResponseObject = {
  content: { 'text/plain': { schema: z.string() } },
  description: 'Not found',
}

const html = (description: string): ZodOpenApiResponseObject => ({
  content: { 'text/html': { schema: z.string() } },
  description,
})

const postImage = (
  contentType: 'image/png' | 'image/svg+xml',
  summary: string,
  description: string,
  path: z.ZodObject = postPath,
): ZodOpenApiOperationObject => ({
  description: `${description} A \`public\` or \`unlisted\` post serves it to anyone; a followers-only post only with its capability \`token\`. Never cached, so un-sharing takes effect at once. No authentication.`,
  requestParams: { path, query: capabilityQuery },
  responses: {
    200: { content: { [contentType]: { schema: binary } }, description: 'The image' },
    404: errorResponse('No such post, not shared with an image, not authorized, or too little data to draw'),
  },
  summary,
  tags: ['Feed'],
  'x-audience': 'public',
})

const activityChart = "The heart-rate chart of a shared activity's post that opted into `include_chart`."
const standingsChart = 'The standings race chart of a challenge post that opted into `include_chart`.'
const trendChart = "The trend chart of a shared exercise's post that opted into `include_chart`."
const blockImage =
  'One chart, correlation or impact block of an article, drawn from live data; prose blocks have no image.'

export const paths: ZodOpenApiPathsObject = {
  '/blog': {
    get: {
      description:
        "The instance's official feed page: the web app's HTML shell with the feed's meta and Atom discovery link in its head, or the generic site meta when the official feed is off. Indexable only when the official feed is on and the site's information pages are indexable (`INDEX_INFO_PAGES`); otherwise `noindex`. No authentication.",
      responses: { 200: html('The page') },
      summary: 'Get the blog page',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/challenge-data/{username}/{token}': {
    get: {
      description:
        "A member's series for the one challenge the token belongs to, served by the member's own instance for the host to pull into standings (the older Aurboda protocol; QuantPub hosts use `/public/{username}/challenge-entries/{token}`). Carries how it was scored so the host can check both sides agree. The token is the capability; no authentication.",
      requestParams: { path: tokenPath },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeDataResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('Unknown token, or the participation was withdrawn'),
      },
      summary: "Get a member's challenge data",
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
  },
  '/oembed': {
    get: {
      description:
        'oEmbed (`link` type) for a public profile or share page URL: its title, author and Open Graph card as the thumbnail. Only public resources resolve. No authentication.',
      requestParams: { query: oembedQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: oembedLinkSchema } },
          description: 'The oEmbed document',
        },
        400: errorResponse('No `url`'),
        404: errorResponse('Not a share URL, or not a public resource'),
        501: errorResponse('A `format` other than `json`'),
      },
      summary: 'Get oEmbed for a share URL',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/public/official-feed': {
    get: {
      description:
        "The instance's official feed (its blog): `public` posts by the users and remote authors the admin chose, carrying one of the chosen tags when any are set, newest first across them. Local posts come as on the author's profile listing, remote ones as on a public tag page. No authentication.",
      requestParams: { query: officialFeedQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: officialFeedResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('The official feed is off'),
      },
      summary: 'List the official feed',
      tags: ['Feed'],
      'x-audience': 'public',
    },
  },
  '/public/official-feed.atom': {
    get: {
      description:
        "The Atom feed of the instance's official feed: its newest entries of every kind, an article with its body. Cached for five minutes. No authentication.",
      responses: { 200: atom('Atom feed'), 404: textNotFound },
      summary: 'Atom feed of the official feed',
      tags: ['Feed'],
      'x-audience': 'public',
    },
  },
  '/public/{username}/articles.atom': {
    get: {
      description:
        "The Atom feed of a user's public articles, for readers without a fediverse account. Unlisted articles stay out. Cached for five minutes. No authentication.",
      requestParams: { path: usernamePath },
      responses: { 200: atom('Atom feed'), 404: textNotFound },
      summary: "Atom feed of a user's articles",
      tags: ['Feed'],
      'x-audience': 'public',
    },
  },
  '/public/{username}/challenge-entries/{token}': {
    get: {
      description:
        "A member's progress in one challenge, served by the member's own instance for the host to pull (QuantPub Challenges §5). The token is the capability; the URL is a secret between member and host. No authentication.",
      requestParams: { path: tokenPath },
      responses: {
        200: {
          content: { 'application/json': { schema: quantChallengeEntrySchema } },
          description: 'The entry',
        },
        404: quantError('Unknown token, or the participation was withdrawn'),
      },
      summary: 'Get a challenge entry',
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
  },
  '/public/{username}/challenges': {
    get: {
      description:
        "A host's public challenges as QuantPub challenge documents; `percentChange` ones only when the reader names that scoring in `scoring`. No authentication.",
      requestParams: { path: usernamePath, query: quantChallengeListQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: quantChallengeListSchema } },
          description: 'The challenges',
        },
        404: quantError('No such user'),
      },
      summary: "List a host's public challenges",
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
  },
  '/public/{username}/challenges/{slug}': {
    get: {
      description:
        'A challenge as a QuantPub challenge document, with its members and the join token a joining server presents. Public and unlisted challenges alike: the slug is the capability. No authentication.',
      requestParams: { path: challengePath },
      responses: {
        200: {
          content: { 'application/json': { schema: quantChallengeDocumentSchema } },
          description: 'The challenge',
        },
        404: quantError('No such user or challenge'),
      },
      summary: 'Get a challenge document',
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
  },
  '/public/{username}/challenges/{slug}/members': {
    delete: {
      description:
        'Leave a challenge over HTTP (QuantPub Challenges §4.2): the registered entry URL proves who leaves. No authentication.',
      requestBody: { content: { 'application/json': { schema: quantChallengeLeaveBodySchema } } },
      requestParams: { path: challengePath },
      responses: {
        200: {
          content: { 'application/json': { schema: quantChallengeLeaveResponseSchema } },
          description: 'Left',
        },
        400: errorResponse('Invalid body'),
        404: quantError('No such challenge, or no member has that entry URL'),
      },
      summary: 'Leave a challenge',
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
    post: {
      description:
        "Join a challenge over HTTP (QuantPub Challenges §4.2): a member's server registers the member's entry URL, presenting the challenge's join token. The host fetches the entry first and refuses one that scores another metric or scoring. Registering the same identity again moves its entry only when `currentEntryUrl` names the registered one. No authentication.",
      requestBody: { content: { 'application/json': { schema: quantChallengeJoinBodySchema } } },
      requestParams: { path: challengePath },
      responses: {
        200: {
          content: { 'application/json': { schema: quantChallengeJoinResponseSchema } },
          description: 'Joined',
        },
        400: {
          content: { 'application/json': { schema: z.union([errorResponseSchema, quantErrorSchema]) } },
          description: 'Invalid body, or the entry URL is unreachable or not a challenge entry',
        },
        403: quantError('Wrong join token'),
        404: quantError('No such challenge'),
        409: quantError(
          'The challenge has ended or is full, the identity is a local member or registered with another entry, or the entry scores something else',
        ),
      },
      summary: 'Join a challenge',
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
  },
  '/public/{username}/challenges/{slug}/standings': {
    get: {
      description:
        "A challenge's standings as a QuantPub document (QuantPub Challenges §6): each member's rank, total and series. No authentication.",
      requestParams: { path: challengePath },
      responses: {
        200: {
          content: { 'application/json': { schema: quantStandingsSchema } },
          description: 'The standings',
        },
        404: quantError('No such challenge'),
      },
      summary: 'Get QuantPub challenge standings',
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
  },
  '/public/{username}/dashboards': {
    get: {
      description:
        "A user's public profile: their public shared dashboards, challenges and shared exercises, display name and whether they have public articles. Challenges scored by improvement are listed only when `scoring` names `percentChange`. No authentication.",
      requestParams: { path: usernamePath, query: quantChallengeListQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: publicProfileResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('No such user'),
      },
      summary: 'Get a public profile',
      tags: ['Feed'],
      'x-audience': 'public',
    },
  },
  '/public/{username}/feed/{postId}': {
    get: {
      description:
        "A post's structured content (typed metrics, inline series, an article's resolved blocks), only what the author shared. Another Aurboda instance fetches it on ingest to render the post natively. A `public` or `unlisted` post resolves for anyone; a followers-only post only with its capability `token`. No authentication.",
      requestParams: { path: postPath, query: capabilityQuery },
      responses: {
        200: {
          content: { 'application/json': { schema: feedPostStructuredResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('No such post, not authorized, or nothing structured to serve'),
      },
      summary: "Get a post's structured content",
      tags: ['Feed'],
      'x-audience': 'federation',
    },
  },
  '/public/{username}/feed/{postId}/blocks/{index}/figure.png': {
    get: postImage(
      'image/png',
      'Get an article block figure',
      `${blockImage} As a figure: the chart under a band naming its number and label as the article's text does.`,
      blockPath,
    ),
  },
  '/public/{username}/feed/{postId}/blocks/{index}/image.png': {
    get: postImage('image/png', 'Get an article block image (PNG)', blockImage, blockPath),
  },
  '/public/{username}/feed/{postId}/blocks/{index}/image.svg': {
    get: postImage('image/svg+xml', 'Get an article block image (SVG)', blockImage, blockPath),
  },
  '/public/{username}/feed/{postId}/chart.png': {
    get: postImage('image/png', 'Get an activity chart (PNG)', activityChart),
  },
  '/public/{username}/feed/{postId}/chart.svg': {
    get: postImage('image/svg+xml', 'Get an activity chart (SVG)', activityChart),
  },
  '/public/{username}/feed/{postId}/route.png': {
    get: postImage(
      'image/png',
      'Get an activity route map',
      "The route map of a shared activity's post that opted into `include_map`.",
    ),
  },
  '/public/{username}/feed/{postId}/standings.png': {
    get: postImage('image/png', 'Get a challenge standings chart (PNG)', standingsChart),
  },
  '/public/{username}/feed/{postId}/standings.svg': {
    get: postImage('image/svg+xml', 'Get a challenge standings chart (SVG)', standingsChart),
  },
  '/public/{username}/feed/{postId}/trend.png': {
    get: postImage('image/png', 'Get an exercise trend chart (PNG)', trendChart),
  },
  '/public/{username}/feed/{postId}/trend.svg': {
    get: postImage('image/svg+xml', 'Get an exercise trend chart (SVG)', trendChart),
  },
  '/public/{username}/posts': {
    get: {
      description:
        "A user's public feed for their profile page: their newest `public` and `unlisted` posts, replies left out, each with the structured content the author shared. Fixed page size. No authentication.",
      requestParams: { path: usernamePath, query: publicPostsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: feedPostsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
        404: errorResponse('No such user'),
      },
      summary: "List a user's public posts",
      tags: ['Feed'],
      'x-audience': 'public',
    },
  },
  '/public/{username}/posts/{postId}': {
    get: {
      description:
        'One post for its permalink page. Only `public` and `unlisted` posts resolve, replies included. No authentication.',
      requestParams: { path: postPath },
      responses: {
        200: {
          content: { 'application/json': { schema: feedPostResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('No such post, or not public or unlisted'),
      },
      summary: 'Get a public post',
      tags: ['Feed'],
      'x-audience': 'public',
    },
  },
  '/public/{username}/series': {
    get: {
      description:
        "Bucketed samples of one metric, served only when a post shared that metric as a series for an activity whose window covers the request; the range is clamped to that window. QuantPub's series endpoint. Never cached, so un-sharing takes effect at once. No authentication.",
      requestParams: { path: usernamePath, query: publicSeriesQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: publicSeriesResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
        404: errorResponse('No such user or metric, or the metric was not shared over that window'),
      },
      summary: 'Get a shared metric series',
      tags: ['Feed'],
      'x-audience': 'federation',
    },
  },
  '/public/{username}/{slug}': {
    get: {
      description:
        'A public or unlisted share by its slug: a shared dashboard (its sanitized config and resolved widget data), a challenge (its spec, members and join token, for other instances to join), or a shared exercise (its sessions). `type` says which. A browsable period dashboard takes `period`. No authentication.',
      requestParams: {
        path: usernamePath.extend({
          slug: z.string().meta({ description: 'Slug of a shared dashboard, challenge or shared exercise' }),
        }),
        query: publicDashboardQuerySchema,
      },
      responses: {
        200: {
          content: {
            'application/json': {
              schema: z.union([
                publicSharedDashboardResponseSchema,
                publicChallengeResponseSchema,
                publicSharedExerciseResponseSchema,
              ]),
            },
          },
          description: 'The share',
        },
        400: errorResponse('A `period` the dashboard does not offer'),
        404: errorResponse('Not found'),
      },
      summary: 'Get a public share',
      tags: ['Feed'],
      'x-audience': 'public',
    },
  },
  '/public/{username}/{slug}/members': {
    post: {
      description:
        "Register back after joining a challenge from another Aurboda instance (the older Aurboda protocol; QuantPub servers use `/public/{username}/challenges/{slug}/members`). The joining instance presents the challenge's join token and its member's data endpoint, which the host probes before accepting. Registering the same identity again replaces its data endpoint only when the new one has the same origin and the same path up to its last segment (the token). No authentication.",
      requestBody: { content: { 'application/json': { schema: registerChallengeMemberBodySchema } } },
      requestParams: { path: challengePath },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Registered',
        },
        400: errorResponse('Invalid body, or the data endpoint is unreachable'),
        403: errorResponse('Wrong join token'),
        404: errorResponse('No such challenge'),
        409: errorResponse(
          'The challenge has ended or is full, the identity is a local member or registered with another endpoint, or the data endpoint scores another measure',
        ),
      },
      summary: 'Register a member from another instance',
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
  },
  '/info-pages/{page}': {
    get: {
      description:
        "One of the site's information pages (`help`, `changelog`, `privacy` or `terms`): the web app's HTML shell with the page's own title and description, which nginx serves at `/help`, `/changelog`, `/privacy` and `/terms`. Indexable, with a canonical link, only where the site's information pages are (`INDEX_INFO_PAGES`, by default on aurboda.net alone); otherwise `noindex`. No authentication.",
      requestParams: {
        path: z.object({
          page: z
            .enum(['changelog', 'help', 'privacy', 'terms'])
            .meta({ description: 'The information page' }),
        }),
      },
      responses: {
        200: html('The page'),
        404: errorResponse('No such information page'),
        503: { description: 'The web app is not available to the backend; nginx then serves its own copy' },
      },
      summary: 'Get an information page',
      tags: ['Feed'],
      'x-audience': 'public',
    },
  },
  '/welcome-page': {
    get: {
      description:
        "The site's landing page: the web app's HTML shell with the site's Open Graph meta, which nginx serves at the site root `/`. Indexable, with a canonical link, only where the site's information pages are (`INDEX_INFO_PAGES`, by default on aurboda.net alone); otherwise `noindex`. No authentication.",
      responses: {
        200: html('The page'),
        503: { description: 'The web app is not available to the backend; nginx then serves its own copy' },
      },
      summary: 'Get the landing page',
      tags: ['Feed'],
      'x-audience': 'public',
    },
  },
}
