import type { ScreentimeCategory } from '@aurboda/api-spec'

export interface CategoryTreeNode {
  category?: ScreentimeCategory
  children: CategoryTreeNode[]
  depth: number
  path: string[]
}

const pathKey = (path: string[]): string => JSON.stringify(path)

/**
 * A node without a category is a group row for an ancestor path no category has. Siblings keep
 * the category order (sort_order, then as given); a group row sits where its first child does.
 */
export const buildCategoryTree = (categories: ScreentimeCategory[]): CategoryTreeNode[] => {
  const ranked = [...categories].sort((a, b) => a.sort_order - b.sort_order)
  const nodes = ranked.map(
    (category): CategoryTreeNode => ({
      category,
      children: [],
      depth: category.name.length - 1,
      path: category.name,
    }),
  )
  const byPath = new Map<string, CategoryTreeNode>()
  for (const node of nodes) {
    if (!byPath.has(pathKey(node.path))) byPath.set(pathKey(node.path), node)
  }

  const roots: CategoryTreeNode[] = []

  const attach = (node: CategoryTreeNode): void => {
    if (node.path.length <= 1) roots.push(node)
    else nodeAt(node.path.slice(0, -1)).children.push(node)
  }

  const nodeAt = (path: string[]): CategoryTreeNode => {
    const existing = byPath.get(pathKey(path))
    if (existing) return existing
    const group: CategoryTreeNode = { children: [], depth: path.length - 1, path }
    byPath.set(pathKey(path), group)
    attach(group)
    return group
  }

  for (const node of nodes) attach(node)

  return roots
}

export const flattenTree = (nodes: CategoryTreeNode[]): CategoryTreeNode[] =>
  nodes.flatMap((node) => [node, ...flattenTree(node.children)])

/** The categories under `category`'s path, as the backend deletes them with it (by name prefix). */
export const descendantCount = (categories: ScreentimeCategory[], category: ScreentimeCategory): number =>
  categories.filter(
    (other) =>
      other.name.length > category.name.length &&
      category.name.every((segment, i) => other.name[i] === segment),
  ).length
