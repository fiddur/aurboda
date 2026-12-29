/** Other ways history comes in, each on a page of its own: the Import history tab's cards besides the archive imports. */
export interface ImportLink {
  id: string
  name: string
  description: string
  href: string
  admin_only?: boolean
}

export const importLinks: ImportLink[] = [
  {
    description: 'Meals with their macros and micronutrients, from a CSV export',
    href: '/data-sources/import/cronometer',
    id: 'cronometer',
    name: 'Cronometer',
  },
  {
    description: 'Lab results from a spreadsheet or a CSV file',
    href: '/reports/import',
    id: 'lab-reports',
    name: 'Lab reports',
  },
  {
    description: 'Screen time categories from ActivityWatch',
    href: '/screentime-categories',
    id: 'activitywatch-categories',
    name: 'ActivityWatch categories',
  },
  {
    admin_only: true,
    description: 'The shared food library, from the Swedish Food Agency (admin)',
    href: '/admin#shared-food-library',
    id: 'livsmedelsverket',
    name: 'Livsmedelsverket',
  },
]

export const visibleImportLinks = (isAdmin: boolean): ImportLink[] =>
  importLinks.filter((link) => isAdmin || !link.admin_only)
