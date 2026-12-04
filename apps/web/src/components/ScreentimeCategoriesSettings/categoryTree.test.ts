import type { ScreentimeCategory } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { buildCategoryTree, type CategoryTreeNode, descendantCount, flattenTree } from './categoryTree'

const category = (name: string[], sort_order = 0): ScreentimeCategory => ({
  id: name.join('/'),
  ignore_case: true,
  name,
  rule_type: 'none',
  sort_order,
})

interface Shape {
  children: Shape[]
  depth: number
  id?: string
  path: string[]
}

const shape = (nodes: CategoryTreeNode[]): Shape[] =>
  nodes.map((node) => ({
    children: shape(node.children),
    depth: node.depth,
    ...(node.category ? { id: node.category.id } : {}),
    path: node.path,
  }))

const rows = (categories: ScreentimeCategory[]) =>
  flattenTree(buildCategoryTree(categories)).map((node) => ({
    depth: node.depth,
    group: !node.category,
    path: node.path.join(' > '),
  }))

describe('buildCategoryTree', () => {
  test('draws a missing parent as a group row with the orphan under it', () => {
    const tree = buildCategoryTree([category(['Comms']), category(['Work', 'Coding'])])

    expect(shape(tree)).toEqual([
      { children: [], depth: 0, id: 'Comms', path: ['Comms'] },
      {
        children: [{ children: [], depth: 1, id: 'Work/Coding', path: ['Work', 'Coding'] }],
        depth: 0,
        path: ['Work'],
      },
    ])
  })

  test('fills every missing level of a deeper gap', () => {
    expect(rows([category(['A', 'B', 'C'])])).toEqual([
      { depth: 0, group: true, path: 'A' },
      { depth: 1, group: true, path: 'A > B' },
      { depth: 2, group: false, path: 'A > B > C' },
    ])
  })

  test('fills only the missing level when an ancestor exists', () => {
    expect(rows([category(['A']), category(['A', 'B', 'C'])])).toEqual([
      { depth: 0, group: false, path: 'A' },
      { depth: 1, group: true, path: 'A > B' },
      { depth: 2, group: false, path: 'A > B > C' },
    ])
  })

  test('shares one group row between orphans with the same missing parent', () => {
    expect(rows([category(['Work', 'Coding']), category(['Work', 'Meetings'])])).toEqual([
      { depth: 0, group: true, path: 'Work' },
      { depth: 1, group: false, path: 'Work > Coding' },
      { depth: 1, group: false, path: 'Work > Meetings' },
    ])
  })

  test('a real parent replaces the group row', () => {
    expect(rows([category(['Comms']), category(['Work']), category(['Work', 'Coding'])])).toEqual([
      { depth: 0, group: false, path: 'Comms' },
      { depth: 0, group: false, path: 'Work' },
      { depth: 1, group: false, path: 'Work > Coding' },
    ])
  })

  test('nests a child under its parent when the child sorts first', () => {
    expect(rows([category(['Work', 'Coding'], 0), category(['Comms'], 1), category(['Work'], 2)])).toEqual([
      { depth: 0, group: false, path: 'Comms' },
      { depth: 0, group: false, path: 'Work' },
      { depth: 1, group: false, path: 'Work > Coding' },
    ])
  })

  test('keeps complete hierarchies as they were', () => {
    const tree = buildCategoryTree([
      category(['Work']),
      category(['Work', 'Coding']),
      category(['Work', 'Coding', 'Review']),
      category(['Media']),
      category(['Media', 'Music']),
    ])

    expect(shape(tree)).toEqual([
      {
        children: [
          {
            children: [
              {
                children: [],
                depth: 2,
                id: 'Work/Coding/Review',
                path: ['Work', 'Coding', 'Review'],
              },
            ],
            depth: 1,
            id: 'Work/Coding',
            path: ['Work', 'Coding'],
          },
        ],
        depth: 0,
        id: 'Work',
        path: ['Work'],
      },
      {
        children: [{ children: [], depth: 1, id: 'Media/Music', path: ['Media', 'Music'] }],
        depth: 0,
        id: 'Media',
        path: ['Media'],
      },
    ])
  })

  test('orders siblings by sort_order, then as given', () => {
    expect(
      rows([
        category(['B'], 1),
        category(['A'], 2),
        category(['C'], 1),
        category(['B', 'Y'], 5),
        category(['B', 'X'], 3),
      ]),
    ).toEqual([
      { depth: 0, group: false, path: 'B' },
      { depth: 1, group: false, path: 'B > X' },
      { depth: 1, group: false, path: 'B > Y' },
      { depth: 0, group: false, path: 'C' },
      { depth: 0, group: false, path: 'A' },
    ])
  })

  test('places a group row where its first child sorts among the siblings', () => {
    expect(
      rows([
        category(['Comms'], 0),
        category(['Media'], 2),
        category(['Work', 'Meetings'], 3),
        category(['Work', 'Coding'], 1),
      ]),
    ).toEqual([
      { depth: 0, group: false, path: 'Comms' },
      { depth: 0, group: true, path: 'Work' },
      { depth: 1, group: false, path: 'Work > Coding' },
      { depth: 1, group: false, path: 'Work > Meetings' },
      { depth: 0, group: false, path: 'Media' },
    ])
  })

  test('keeps every category when two share a name', () => {
    const first = { ...category(['Work']), id: 'first' }
    const second = { ...category(['Work']), id: 'second' }
    const ids = flattenTree(buildCategoryTree([first, second, category(['Work', 'Coding'])])).map(
      (node) => node.category?.id,
    )

    expect(ids).toEqual(['first', 'Work/Coding', 'second'])
  })
})

describe('descendantCount', () => {
  test('counts every category under the path, also those nested under a duplicate of it', () => {
    const work = category(['Work'])
    const twin = { ...category(['Work']), id: 'Work-2' }
    const coding = category(['Work', 'Coding'])
    const all = [work, twin, coding, category(['Work', 'Coding', 'Review']), category(['Mail'])]
    expect(descendantCount(all, work)).toBe(2)
    expect(descendantCount(all, twin)).toBe(2)
    expect(descendantCount(all, coding)).toBe(1)
  })
})
