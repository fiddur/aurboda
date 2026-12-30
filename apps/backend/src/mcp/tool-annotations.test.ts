import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import {
  CREDENTIAL_TOOLS,
  DESTRUCTIVE_TOOLS,
  OPEN_WORLD_TOOLS,
  READ_ONLY_TOOLS,
  toolAnnotations,
} from './tool-annotations.ts'

const registeredToolNames = (): Set<string> => {
  const dir = import.meta.dirname
  const files = [
    ...readdirSync(dir)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .map((file) => join(dir, file)),
    join(dir, '..', 'mcp.ts'),
  ]
  return new Set(
    files.flatMap((file) =>
      [...readFileSync(file, 'utf-8').matchAll(/server\.(?:tool|registerTool)\(\s*'([a-z][a-z0-9_]*)'/g)].map(
        (match) => match[1] ?? '',
      ),
    ),
  )
}

describe('toolAnnotations', () => {
  test('a read tool is read-only and closed-world', () => {
    expect(toolAnnotations('get_note')).toEqual({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    })
    expect(toolAnnotations('describe_tools')).toEqual({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    })
  })

  test('a delete is destructive and idempotent', () => {
    expect(toolAnnotations('delete_note')).toEqual({
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    })
  })

  test('an add is neither destructive nor idempotent', () => {
    expect(toolAnnotations('add_note')).toMatchObject({ destructiveHint: false, idempotentHint: false })
  })

  test('an update is idempotent but not destructive', () => {
    expect(toolAnnotations('update_note')).toMatchObject({ destructiveHint: false, idempotentHint: true })
  })

  test('a merge is destructive', () => {
    expect(toolAnnotations('merge_people')).toMatchObject({ destructiveHint: true, readOnlyHint: false })
  })

  test('a sync reaches outside the server', () => {
    expect(toolAnnotations('sync_source')).toMatchObject({ openWorldHint: true, readOnlyHint: false })
  })

  test.each(['disconnect_nextcloud', 'unfollow_account'])('%s is destructive', (name) => {
    expect(toolAnnotations(name)).toEqual({
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    })
  })

  test('matching routes writes', () => {
    expect(toolAnnotations('run_track_task')).toMatchObject({ openWorldHint: false, readOnlyHint: false })
  })

  test('setting a value back is an edit, not a deletion', () => {
    expect(toolAnnotations('set_exercise_timer')).toMatchObject({
      destructiveHint: false,
      idempotentHint: true,
    })
  })

  test.each(['follow_account', 'unfollow_account', 'set_post_reaction', 'run_source_task'])(
    '%s reaches outside the server',
    (name) => {
      expect(toolAnnotations(name)).toMatchObject({ openWorldHint: true, readOnlyHint: false })
    },
  )

  test("matching a recipe's ingredients only reads, at the recipe's site", () => {
    expect(toolAnnotations('match_recipe_ingredients')).toEqual(toolAnnotations('preview_recipe'))
    expect(toolAnnotations('preview_recipe')).toMatchObject({ openWorldHint: true, readOnlyHint: true })
  })

  test('exporting the database hands out a credential, so it is not read-only', () => {
    expect(toolAnnotations('export_data_dump')).toEqual({
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      readOnlyHint: false,
    })
  })

  test('exporting an article only reads', () => {
    expect(toolAnnotations('export_article_markdown')).toEqual({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    })
  })

  test('an export is not read-only by its name', () => {
    expect(toolAnnotations('export_something')).toBeUndefined()
  })

  test('a name matching no rule is unclassified', () => {
    expect(toolAnnotations('frobnicate_thing')).toBeUndefined()
  })
})

describe('registered tools', () => {
  const names = registeredToolNames()

  test('the registration scan finds the tools', () => {
    expect(names.size).toBeGreaterThan(300)
  })

  test('every registered tool is classified', () => {
    expect([...names].filter((name) => toolAnnotations(name) === undefined)).toEqual([])
  })

  test('every explicitly named tool is registered', () => {
    const named = [...OPEN_WORLD_TOOLS, ...DESTRUCTIVE_TOOLS, ...READ_ONLY_TOOLS, ...CREDENTIAL_TOOLS]
    expect(named.filter((name) => !names.has(name))).toEqual([])
  })
})
