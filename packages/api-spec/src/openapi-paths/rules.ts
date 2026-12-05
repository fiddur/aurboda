import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import {
  addAutoshareRuleBodySchema,
  autoshareRuleResponseSchema,
  autoshareRulesResponseSchema,
  previewAutoshareRuleResponseSchema,
  updateAutoshareRuleBodySchema,
} from '../schemas/autoshare-rules.ts'
import { baseResponseSchemaMeta } from '../schemas/common.ts'
import {
  addDeductionRuleBodySchema,
  deductionRuleResponseSchema,
  deductionRulesResponseSchema,
  evaluateDeductionRulesResponseSchema,
  previewDeductionRuleBodySchema,
  previewDeductionRuleResponseSchema,
  updateDeductionRuleBodySchema,
} from '../schemas/deduction-rules.ts'
import { errorResponse, unknownPeopleErrorResponse } from './responses.ts'

const ruleIdPathSchema = z.object({ id: z.string().uuid().meta({ description: 'Rule ID' }) })

export const paths: ZodOpenApiPathsObject = {
  '/autoshare-rules': {
    get: {
      description:
        'List your auto-share rules (predicate, share template and enabled state) with how many posts each has auto-created.',
      responses: {
        200: {
          content: { 'application/json': { schema: autoshareRulesResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List auto-share rules',
      tags: ['Feed'],
    },
    post: {
      description:
        'Create an auto-share rule (e.g. "share runs longer than 15 minutes", or with `data_filters` "share yoga sessions that have a session name"). The rule is created disabled; enable it with an update once what it will publish is confirmed. Auto-created posts share the listed metrics and series at the given visibility, exactly like a manual share.',
      requestBody: { content: { 'application/json': { schema: addAutoshareRuleBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: autoshareRuleResponseSchema } },
          description: 'The new rule',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add an auto-share rule',
      tags: ['Feed'],
    },
  },
  '/autoshare-rules/preview': {
    post: {
      description:
        'Dry-run an auto-share rule: how many activities (merge groups) in the last 30 days would have matched its predicate, whether shared already or not and ignoring `max_age_hours`. Creates and changes nothing; use it before enabling.',
      requestBody: { content: { 'application/json': { schema: addAutoshareRuleBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: previewAutoshareRuleResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Preview an auto-share rule',
      tags: ['Feed'],
    },
  },
  '/autoshare-rules/{id}': {
    delete: {
      description:
        'Delete an auto-share rule and withdraw the auto-shares it has pending. Posts it already created stay on the feed.',
      requestParams: { path: ruleIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Deleted',
        },
        404: errorResponse('Rule not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete an auto-share rule',
      tags: ['Feed'],
    },
    patch: {
      description:
        "Update an auto-share rule. `enabled: true` activates it: from then on, newly ingested matching activities that ended within the rule's `max_age_hours` are published to the feed, never retroactively. A rule left disabled has its pending auto-shares withdrawn.",
      requestBody: { content: { 'application/json': { schema: updateAutoshareRuleBodySchema } } },
      requestParams: { path: ruleIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: autoshareRuleResponseSchema } },
          description: 'The updated rule',
        },
        400: errorResponse('Invalid body'),
        404: errorResponse('Rule not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update an auto-share rule',
      tags: ['Feed'],
    },
  },
  '/deduction-rules': {
    get: {
      description:
        'List all deduction rules. Rules create, enrich or retype activities when their data conditions are met.',
      responses: {
        200: {
          content: { 'application/json': { schema: deductionRulesResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List deduction rules',
      tags: ['Activities'],
    },
    post: {
      description:
        'Create a deduction rule that creates, enriches or retypes activities from data conditions (activities, tags, screentime categories, activity data, locations, scrobbles, media plays, dates and computed activity features). All conditions must overlap in time. The rule is applied to all historical data in the background.',
      requestBody: { content: { 'application/json': { schema: addDeductionRuleBodySchema } } },
      responses: {
        201: {
          content: { 'application/json': { schema: deductionRuleResponseSchema } },
          description: 'The new rule',
        },
        400: unknownPeopleErrorResponse(
          'Invalid body, an unknown output activity type, or an unknown person',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add a deduction rule',
      tags: ['Activities'],
    },
  },
  '/deduction-rules/evaluate': {
    post: {
      description:
        'Evaluate all enabled deduction rules again over all historical data, in the background: the activities they created are cleaned up and deduced from scratch.',
      responses: {
        200: {
          content: { 'application/json': { schema: evaluateDeductionRulesResponseSchema } },
          description: 'How many rules were queued for evaluation',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Evaluate deduction rules',
      tags: ['Activities'],
    },
  },
  '/deduction-rules/preview': {
    post: {
      description:
        'Dry-run a deduction rule definition: how many activities it would create, enrich or categorise over the last 90 days, without changing anything. With `rule_id`, what that saved rule already decided is not counted again.',
      requestBody: { content: { 'application/json': { schema: previewDeductionRuleBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: previewDeductionRuleResponseSchema } },
          description: 'Successful response',
        },
        400: unknownPeopleErrorResponse('Invalid body or rule, or an unknown person'),
        404: errorResponse('The rule given as rule_id was not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Preview a deduction rule',
      tags: ['Activities'],
    },
  },
  '/deduction-rules/{id}': {
    delete: {
      description: 'Delete a deduction rule and all activities it created.',
      requestParams: { path: ruleIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deductionRuleResponseSchema } },
          description: 'Deleted',
        },
        404: errorResponse('Deduction rule not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete a deduction rule',
      tags: ['Activities'],
    },
    patch: {
      description:
        'Update a deduction rule; only the fields given change. An enabled rule is evaluated again over all historical data in the background; a disabled one has the activities it created removed.',
      requestBody: { content: { 'application/json': { schema: updateDeductionRuleBodySchema } } },
      requestParams: { path: ruleIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deductionRuleResponseSchema } },
          description: 'The updated rule',
        },
        400: unknownPeopleErrorResponse(
          'Invalid body, an unknown output activity type, or an unknown person',
        ),
        404: errorResponse('Deduction rule not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update a deduction rule',
      tags: ['Activities'],
    },
  },
}
