import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import { baseResponseSchemaMeta } from '../schemas/common.ts'
import {
  distinctAppsQuerySchema,
  distinctAppsResponseSchema,
  productivityRecordResponseSchema,
  screentimeBucketedQuerySchema,
  screentimeBucketedResponseSchema,
  uncategorizedAppsQuerySchema,
  uncategorizedAppsResponseSchema,
} from '../schemas/productivity.ts'
import {
  createScreentimeCategoryBodySchema,
  deleteScreentimeCategoryResponseSchema,
  importAwCategoriesBodySchema,
  moveScreentimeCategoryBodySchema,
  moveScreentimeCategoryResponseSchema,
  recategorizationStatusResponseSchema,
  recategorizeScreentimeResponseSchema,
  screentimeCategoryDefaultsResponseSchema,
  screentimeCategoryListResponseSchema,
  screentimeCategoryResponseSchema,
  updateScreentimeCategoryBodySchema,
} from '../schemas/screentime-categories.ts'
import { errorResponse } from './responses.ts'

const productivityIdPathSchema = z.object({
  id: z.string().uuid().meta({ description: 'Productivity record ID' }),
})

const categoryIdPathSchema = z.object({
  id: z.string().uuid().meta({ description: 'Screentime category ID' }),
})

export const paths: ZodOpenApiPathsObject = {
  '/productivity/apps': {
    get: {
      description:
        'Every combination of app, window title and resolved category seen in the productivity records, with its record count, total duration and last occurrence; the category is the one the screentime rules resolve it to. With `category_id`, only the combinations in that category and its subcategories.',
      requestParams: { query: distinctAppsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: distinctAppsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
        404: errorResponse('Category not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List apps',
      tags: ['Productivity'],
    },
  },
  '/productivity/bucketed': {
    get: {
      description:
        'Screen time bucketed by time interval and grouped by category: the duration per resolved category in each bucket, for stacked charts of where the time went. Buckets align to `tz`, UTC by default.',
      requestParams: { query: screentimeBucketedQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: screentimeBucketedResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get bucketed screen time',
      tags: ['Productivity'],
    },
  },
  '/productivity/uncategorized-apps': {
    get: {
      description:
        'Screen time in a time window that no screen-time category matches, grouped by app: the uncategorized total, the number of such apps, and the apps with most time first, each with its most used window titles.',
      requestParams: { query: uncategorizedAppsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: uncategorizedAppsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Uncategorized apps',
      tags: ['Productivity'],
    },
  },
  '/productivity/{id}': {
    delete: {
      description: 'Delete a productivity record. It can be restored.',
      requestParams: { path: productivityIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Deleted',
        },
        404: errorResponse('Productivity record not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete a productivity record',
      tags: ['Productivity'],
    },
    get: {
      description: 'One productivity record, with the category the screentime rules resolve it to.',
      requestParams: { path: productivityIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: productivityRecordResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('Productivity record not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get a productivity record',
      tags: ['Productivity'],
    },
  },
  '/productivity/{id}/restore': {
    post: {
      description: 'Restore a deleted productivity record.',
      requestParams: { path: productivityIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Restored',
        },
        404: errorResponse('Record not found or not deleted'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Restore a productivity record',
      tags: ['Productivity'],
    },
  },
  '/screentime-categories': {
    get: {
      description:
        'List all screentime categories: the hierarchical rules that categorize app and website usage.',
      responses: {
        200: {
          content: { 'application/json': { schema: screentimeCategoryListResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List screentime categories',
      tags: ['Productivity'],
    },
    post: {
      description:
        'Add a screentime category rule. Categories match app names and window titles with a regex, and are hierarchical: ["Work", "Programming"] is a child of ["Work"]. Existing records are recategorized.',
      requestBody: { content: { 'application/json': { schema: createScreentimeCategoryBodySchema } } },
      responses: {
        201: {
          content: { 'application/json': { schema: screentimeCategoryResponseSchema } },
          description: 'The new category',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add a screentime category',
      tags: ['Productivity'],
    },
  },
  '/screentime-categories/defaults': {
    get: {
      description: 'The default screentime categories, matching the ActivityWatch defaults.',
      responses: {
        200: {
          content: { 'application/json': { schema: screentimeCategoryDefaultsResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List default screentime categories',
      tags: ['Productivity'],
    },
  },
  '/screentime-categories/import-activitywatch': {
    post: {
      description:
        'Import screentime categories from ActivityWatch: the `categories` given, or else those fetched from the settings API of the ActivityWatch server at `url`. `replace` replaces all existing categories instead of adding to them; without it the import appends, with no de-duplication by name. Returns the imported categories.',
      requestBody: { content: { 'application/json': { schema: importAwCategoriesBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: screentimeCategoryListResponseSchema } },
          description: 'The imported categories',
        },
        400: errorResponse(
          'Invalid body, an ActivityWatch URL that is not http(s), or a private address the server does not allow',
        ),
        502: errorResponse('ActivityWatch could not be reached or answered without categories'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Import ActivityWatch categories',
      tags: ['Productivity'],
    },
  },
  '/screentime-categories/recategorization': {
    get: {
      description:
        "Whether a recategorization of the user's screen time is running or waiting to run, on any server process. A rule change starts one in the background; the web polls this to show a notice and refresh when it is done.",
      responses: {
        200: {
          content: { 'application/json': { schema: recategorizationStatusResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Recategorization status',
      tags: ['Productivity'],
    },
  },
  '/screentime-categories/recategorize': {
    post: {
      description:
        'Recategorize all screentime records against the current category rules, then rebuild the screentime activities from them. For after bulk rule changes.',
      responses: {
        200: {
          content: { 'application/json': { schema: recategorizeScreentimeResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Recategorize screen time',
      tags: ['Productivity'],
    },
  },
  '/screentime-categories/{id}': {
    delete: {
      description: 'Delete a screentime category and all its children. Existing records are recategorized.',
      requestParams: { path: categoryIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteScreentimeCategoryResponseSchema } },
          description: 'Deleted',
        },
        404: errorResponse('Category not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete a screentime category',
      tags: ['Productivity'],
    },
    get: {
      description: 'One screentime category.',
      requestParams: { path: categoryIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: screentimeCategoryResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('Category not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get a screentime category',
      tags: ['Productivity'],
    },
    patch: {
      description:
        'Update a screentime category. Only the fields given change; existing records are recategorized when its rule or name changes.',
      requestBody: { content: { 'application/json': { schema: updateScreentimeCategoryBodySchema } } },
      requestParams: { path: categoryIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: screentimeCategoryResponseSchema } },
          description: 'The updated category',
        },
        400: errorResponse('Invalid body'),
        404: errorResponse('Category not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update a screentime category',
      tags: ['Productivity'],
    },
    put: {
      description:
        'Create or replace the screentime category with this ID. Existing records are recategorized.',
      requestBody: { content: { 'application/json': { schema: createScreentimeCategoryBodySchema } } },
      requestParams: { path: categoryIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: screentimeCategoryResponseSchema } },
          description: 'The stored category',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Create or replace a screentime category',
      tags: ['Productivity'],
    },
  },
  '/screentime-categories/{id}/move': {
    patch: {
      description:
        'Move a screentime category, with its children, under another parent, or to the root with `new_parent_id` null.',
      requestBody: { content: { 'application/json': { schema: moveScreentimeCategoryBodySchema } } },
      requestParams: { path: categoryIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: moveScreentimeCategoryResponseSchema } },
          description: 'How many categories moved; `success` is false when none did',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Move a screentime category',
      tags: ['Productivity'],
    },
  },
}
