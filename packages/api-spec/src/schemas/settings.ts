import { z } from 'zod'

import { defaultFeedTags, maxPostTags } from '../hashtags.ts'
import { DEFAULT_APP_TABS, MAX_APP_TABS, MAX_PINNED_PAGES } from '../menu.ts'
import {
  baseResponseSchema,
  dateOnlySchema,
  energySources,
  hrZoneSourceSchema,
  iso8601DateTimeSchema,
} from './common.ts'
import { dashboardConfigSchema } from './dashboard.ts'
import { effectiveSyncStaleDays, staleAlertSourceIdSchema } from './data-sources-overview.ts'
import { hashtagInputSchema } from './feed.ts'
import { goalsSchema } from './goals.ts'
import { journalContextItemsSchema } from './journal-context.ts'
import { displayNameInputSchema } from './profile.ts'
import { reminderTimeOfDayRe } from './reminders.ts'
import { reportImportMappingSchema } from './reports.ts'
import { defaultSleepNeedMinutes, sleepNeedMinutesSchema } from './sleep.ts'
import { garminDataTypeSchema } from './sync.ts'
import { type Timer, timerInputSchema, timerSchema, timerSoundSchema } from './timers.ts'
import { ianaTimezoneSchema } from './timezone.ts'
import { trainingLoadSettingsSchema } from './training-load.ts'

const hrZoneThresholdSchema = z.number().int().positive()

export const hrZoneThresholdsSchema = z
  .object({
    1: hrZoneThresholdSchema.meta({ description: 'Zone 1 threshold (bpm)', example: 90 }),
    2: hrZoneThresholdSchema.meta({ description: 'Zone 2 threshold (bpm)', example: 108 }),
    3: hrZoneThresholdSchema.meta({ description: 'Zone 3 threshold (bpm)', example: 126 }),
    4: hrZoneThresholdSchema.meta({ description: 'Zone 4 threshold (bpm)', example: 144 }),
    5: hrZoneThresholdSchema.meta({ description: 'Zone 5 threshold (bpm)', example: 162 }),
  })
  .refine((data) => data[1] < data[2] && data[2] < data[3] && data[3] < data[4] && data[4] < data[5], {
    message: 'HR zone thresholds must be in ascending order',
  })
  .meta({ id: 'HrZoneThresholds' })

export type HrZoneThresholds = z.infer<typeof hrZoneThresholdsSchema>

export const hrZoneSourceChoiceSchema = hrZoneSourceSchema.extract(['garmin']).meta({
  description: 'A zone source chosen over the custom, age-based and default ones: garmin',
  id: 'HrZoneSourceChoice',
})

export type HrZoneSourceChoice = z.infer<typeof hrZoneSourceChoiceSchema>

export const biologicalSexSchema = z.enum(['male', 'female']).meta({
  description: 'Biological sex (used for calorie calculation formulas)',
  example: 'male',
  id: 'BiologicalSex',
})

export type BiologicalSex = z.infer<typeof biologicalSexSchema>

export const energySourceSchema = z.enum(energySources).meta({
  description:
    "Where calories (calories_active, calories_total) are read from: `aurboda`, Aurboda's own per-minute calculation from heart rate (the default), or a provider's daily totals: `garmin` (Garmin's daily summary), `health_connect` (Health Connect's daily totals) or `apple_health` (Apple Health's daily totals from the Health Bridge app). Training load and an activity's own calories always use Aurboda's calculation.",
  example: 'aurboda',
  id: 'EnergySource',
})

export const birthDateSchema = z.iso.date().meta({
  description: 'Birth date in YYYY-MM-DD format',
  example: '1985-06-15',
})

export const rescueTimeKeySchema = z.string().min(1, 'RescueTime API key cannot be empty').meta({
  description: 'RescueTime API key (personal token)',
})

export const gravlApiTokenSchema = z.string().min(1, 'Gravl API token cannot be empty').meta({
  description: 'Gravl personal access token (gat_…), used when no OAuth grant exists',
})

export const homeAssistantUrlSchema = z
  .string()
  .url()
  .refine(
    (value) => {
      try {
        const url = new URL(value)
        return (
          (url.protocol === 'http:' || url.protocol === 'https:') &&
          url.username === '' &&
          url.password === '' &&
          url.search === '' &&
          url.hash === ''
        )
      } catch {
        return false
      }
    },
    { message: 'Home Assistant URL must be an http(s) URL without credentials, query or fragment' },
  )
  .meta({
    description: 'Base URL of the Home Assistant server, as reachable from the Aurboda server',
    example: 'https://ha.example.org',
  })

export const homeAssistantTokenSchema = z.string().min(1, 'Home Assistant token cannot be empty').meta({
  description: 'Home Assistant long-lived access token',
})

export const homeAssistantEntityIdSchema = z
  .string()
  .regex(/^(device_tracker|person)\.[a-z0-9_]+$/, 'Must be a device_tracker.* or person.* entity id')
  .meta({
    description: 'Home Assistant entity that carries the phone position (device_tracker.* or person.*)',
    example: 'device_tracker.pixel_8',
  })

export const syncIntervalsSchema = z
  .record(
    z.string().meta({
      description:
        'Provider name (gravl, garmin, oura, rescuetime, lastfm, calendar, home_assistant, weather, dropbox, withings, wahoo, nextcloud) or "default"',
    }),
    z.number().int().min(5).max(1440).meta({ description: 'Poll interval in minutes (5–1440)' }),
  )
  .meta({
    id: 'SyncIntervals',
    description:
      'How often the background scheduler polls each pull-based provider, in minutes. Keyed by provider name; the "default" key applies to providers without their own entry. Providers not listed fall back to the server default.',
  })

export type SyncIntervals = z.infer<typeof syncIntervalsSchema>

export const lastFmUsernameSchema = z.string().min(1, 'Last.fm username cannot be empty').meta({
  description: 'Last.fm username for scrobble sync',
})

export const tagMappingsSchema = z.record(z.string(), z.string()).meta({
  description: 'Tag mappings from Oura tag_type_code UUIDs to display names',
  id: 'TagMappings',
})

/** @deprecated Use itemIconsSchema instead. */
export const tagIconsSchema = z.record(z.string(), z.string()).meta({
  description: 'Tag icon mappings (tag key or display name -> emoji character or image URL)',
  id: 'TagIcons',
})

/**
 * Keys name the item by its id, so a renamed item keeps its icon:
 * - Activity types: `activity:<activity type name>`, e.g. "activity:sleep"
 * - Screen time categories: `category:<screen time category id>`
 * - Exercise types: `exercise:<exercise name>`, e.g. "exercise:Running"
 * - Meal types: `meal:<meal type>`
 *
 * Name keys from before (a tag's display name such as "Coffee", or a category path such as
 * "category:Work > Programming") are still read, and are re-keyed when the map is written.
 *
 * Values are emoji characters or image URLs. An empty string explicitly clears the default icon.
 */
export const itemIconsSchema = z.record(z.string(), z.string()).meta({
  description:
    'Unified icon mappings for all timeline items. Keys: activity:<activity type name>, category:<screen time category id>, exercise:<exercise name>, meal:<meal type>. Name keys from before (a tag display name such as Coffee, or category:Work > Programming) are still read, and are re-keyed by id when written.',
  id: 'ItemIcons',
})

const calendarRefPattern = z
  .string()
  .regex(/^[0-9a-f]{16}$/, { message: 'A calendar ref is 16 lowercase hex characters' })

export const calendarConfigSchema = z
  .object({
    name: z.string().min(1).meta({ description: 'Display name for the calendar' }),
    ref: calendarRefPattern.meta({
      description:
        'Identifies the stored calendar without revealing its address: 16 hex characters derived from its URL, which stay the same as long as the URL does. Send it back in an update to keep this calendar.',
    }),
    host: z.string().meta({
      description:
        'Host name of the ICS URL, with its port if any; empty when the stored URL has none. The settings API never returns the URL itself, since a private calendar address is enough to read the calendar.',
    }),
    username: z.string().optional().meta({ description: 'User name the calendar is fetched with' }),
    password_set: z.boolean().default(false).meta({
      description: 'Whether a password is stored (the settings API never returns the password itself)',
    }),
  })
  .meta({ id: 'CalendarConfig' })

export type CalendarConfig = z.infer<typeof calendarConfigSchema>

export const calendarsSchema = z.array(calendarConfigSchema).meta({
  description:
    'The calendars added by ICS URL, by name, host and `ref`; the URLs and passwords are never returned. The list can be sent back as it is in an update, which keeps them.',
  id: 'Calendars',
})

export const calendarConfigInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .meta({ description: 'Display name for the calendar, different from the other calendars' }),
    url: z.string().url().optional().meta({
      description:
        'ICS URL for the calendar. Write-only: never returned by the settings API. Left out keeps the stored URL of the calendar that has this `ref` and name, or this name when `ref` is left out too, and is refused when no stored calendar matches. A user name and password in it (https://user:pass@host/…) are moved to `username` and `password` when those are left out.',
    }),
    ref: calendarRefPattern.optional().meta({
      description:
        "The `ref` the settings answer gives for a stored calendar, which says whose URL to keep when `url` is left out. The name must be that calendar's too. Needed only when several stored calendars share a name; ignored when `url` is given.",
    }),
    username: z
      .string()
      .trim()
      .max(255)
      .refine((value) => !value.includes(':'), { message: 'A calendar user name cannot contain a colon' })
      .nullable()
      .optional()
      .meta({
        description:
          'User name for a calendar that asks for a sign-in (HTTP Basic Auth). Left out, empty or null means none, which also drops the stored password.',
      }),
    password: z.string().max(1024).nullable().optional().meta({
      description:
        'Password for the user name; for Nextcloud, an app password. Write-only: never returned by the settings API. Left out or empty keeps the stored password of the calendar with the same URL (also one kept by leaving `url` out) and user name; null removes it. Changing the URL or the user name without giving the password drops the stored one.',
    }),
  })
  .refine(({ password, username }) => !password || !!username, {
    message: 'A calendar password needs a user name',
    path: ['password'],
  })
  .meta({ id: 'CalendarConfigInput' })

export type CalendarConfigInput = z.infer<typeof calendarConfigInputSchema>

export const calendarsInputSchema = z
  .array(calendarConfigInputSchema)
  .superRefine((calendars, ctx) => {
    const names = calendars.map(({ name }) => name)
    const repeated = new Set(names.filter((name, index) => names.indexOf(name) !== index))
    for (const name of repeated) {
      ctx.addIssue({ code: 'custom', message: `Calendar names must be unique: ${name}` })
    }
  })
  .meta({
    description:
      'The whole list of calendars: a calendar left out is removed. A calendar already stored needs only its name, `ref` and user name, which keeps its URL and password. Names must be unique, since stored events are told apart by calendar name.',
    id: 'CalendarsInput',
  })

export type TagMappings = z.infer<typeof tagMappingsSchema>

export const mealSlotSchema = z
  .object({
    default_hour: z.number().int().min(0).max(23).meta({ description: 'Default hour of day (0-23)' }),
    name: z.string().min(1).meta({ description: 'Meal slot name (e.g., "Breakfast", "Lunch")' }),
  })
  .meta({ id: 'MealSlot', description: 'A configured meal slot for quick-logging' })

export type MealSlot = z.infer<typeof mealSlotSchema>

export const mealSlotsSchema = z.array(mealSlotSchema).meta({
  id: 'MealSlots',
  description: 'Configured meal slots for quick-logging',
})

export const sensitivityAreasSchema = z.array(z.string().min(1)).meta({
  id: 'SensitivityAreas',
  description: 'Sensitivity areas to track in meals (e.g., "gluten", "dairy", "red_meat")',
})

/**
 * Maps exact food item names to sensitivity areas they contain.
 * E.g., { "Toasted rye bread": ["gluten"], "Milk": ["dairy"] }
 */
export const foodSensitivityMapSchema = z.record(z.string(), z.array(z.string())).meta({
  id: 'FoodSensitivityMap',
  description: 'Mapping from food item names to sensitivity areas they contain',
})

const mafHrSchema = z.number().int().min(80).max(220)

export const onboardingStepIds = [
  'focus',
  'android_app',
  'wearable',
  'computer_time',
  'social',
  'ask_ai',
] as const

export const onboardingStepIdSchema = z.enum(onboardingStepIds).meta({
  description: 'A step of the dashboard "Get started" guide',
  id: 'OnboardingStepId',
})

export type OnboardingStepId = z.infer<typeof onboardingStepIdSchema>

export const timelineDailyMetrics = [
  'resting_heart_rate',
  'sleep_duration',
  'hrv_rmssd',
  'steps',
  'weight',
] as const

export const timelineDailyMetricSchema = z.enum(timelineDailyMetrics).meta({
  description:
    'A daily metric the Timeline can draw as its own track at week and month spans; sleep_duration is the sleep that ends on each day, the rest are metric names',
  id: 'TimelineDailyMetric',
})

export type TimelineDailyMetric = z.infer<typeof timelineDailyMetricSchema>

export const defaultTimelineDailyMetrics: TimelineDailyMetric[] = ['resting_heart_rate']

const timelineDailyMetricsSchema = z
  .array(timelineDailyMetricSchema)
  .max(timelineDailyMetrics.length)
  .refine((names) => new Set(names).size === names.length, {
    message: 'Timeline daily metrics must not repeat',
  })

export const maxHiddenPages = 200

export const hiddenPagesSchema = z
  .array(
    z.string().startsWith('/', 'A hidden page is a menu path starting with /').max(200).meta({
      description: 'A menu path, e.g. /meals',
      example: '/meals',
    }),
  )
  .max(maxHiddenPages)
  .meta({
    description:
      "Menu paths the user hid from the menus (web sidebar and phone menu, the Android app's More tab and bottom bar). Hiding only removes the menu link: the page, its data and the API stay. Home, Settings, Help, Notifications and the admin pages are always shown, whatever the list says; unknown paths are kept.",
    id: 'HiddenPages',
  })

export const pinnedPagesSchema = z
  .array(
    z.string().startsWith('/', 'A pinned page is a menu path starting with /').max(200).meta({
      description: 'A menu path, e.g. /meals',
      example: '/meals',
    }),
  )
  .max(MAX_PINNED_PAGES)
  .meta({
    description:
      "Menu paths the user pinned to the top of the menus (web sidebar and phone menu, the Android app's More tab), in the order they show. A pinned page also stays in its section. Any page of a menu section can be pinned; a path that is not one is dropped when saved.",
    id: 'PinnedPages',
  })

export const appTabsSchema = z
  .array(
    z
      .string()
      .regex(/^(\/|app:)/, 'A tab is a menu path starting with / or an app screen starting with app:')
      .max(200)
      .meta({
        description:
          'A menu path, e.g. /meals or / (Home), or a screen of the app: app:sync (Sync), app:live (Live sensors) or app:account (Account & server)',
        example: '/meals',
      }),
  )
  .max(MAX_APP_TABS)
  .meta({
    description:
      "The places on the Android app's bottom bar, in order, before More, which is always last and lists everything else. The app opens on the first. An entry that is no such place, and a repeat, is dropped when saved.",
    id: 'AppTabs',
  })

export const ffmiIgnoredSourcesSchema = z.array(z.string().min(1).max(50)).max(20).meta({
  description:
    'Sources whose body fat and lean body mass values the fat-free mass index leaves out, e.g. a scale whose body fat estimate jumps from day to day; weight and height count from every source.',
  id: 'FfmiIgnoredSources',
})

const streakReminderTimeSchema = z
  .string()
  .regex(reminderTimeOfDayRe, 'Must be HH:MM in five-minute steps')
  .nullable()

export const goalStreakRemindersSchema = z
  .object({
    last_call: streakReminderTimeSchema.meta({
      description:
        'Local time (HH:MM, five-minute steps) of the last call for the streaks still short today, or null for none',
      example: '18:00',
    }),
    morning: streakReminderTimeSchema.meta({
      description:
        'Local time (HH:MM, five-minute steps) of the morning plan listing the streaks open today, or null for none',
      example: '07:00',
    }),
  })
  .meta({
    description:
      "When the goal streak notifications come, in the user's time zone: the morning plan and the last call",
    id: 'GoalStreakReminders',
  })

export type GoalStreakReminders = z.infer<typeof goalStreakRemindersSchema>

export const defaultGoalStreakReminders = {
  last_call: '18:00',
  morning: '07:00',
} as const satisfies GoalStreakReminders

/** Only on the update: a pair stored in reverse order before this check must still read. */
const goalStreakRemindersInputSchema = goalStreakRemindersSchema.refine(
  ({ last_call, morning }) => morning === null || last_call === null || morning < last_call,
  { message: 'The morning plan must be earlier than the last call' },
)

export const searchIndexingKinds = [
  'profile',
  'articles',
  'posts',
  'dashboards',
  'challenges',
  'exercises',
] as const

export type SearchIndexingKind = (typeof searchIndexingKinds)[number]

export const searchIndexingSchema = z
  .object({
    articles: z.boolean().meta({
      description:
        'Open your public articles (`/u/<user>/posts/<id>` of an article) and their list (`/u/<user>/articles`)',
    }),
    challenges: z.boolean().meta({ description: 'Open your public challenges (`/u/<user>/<slug>`)' }),
    dashboards: z.boolean().meta({ description: 'Open your public shared dashboards (`/u/<user>/<slug>`)' }),
    exercises: z.boolean().meta({ description: 'Open your public shared exercises (`/u/<user>/<slug>`)' }),
    posts: z.boolean().meta({
      description:
        'Open your other public posts (`/u/<user>/posts/<id>`), such as shared activities, auto-shared ones included',
    }),
    profile: z.boolean().meta({ description: 'Open your profile page (`/u/<user>`)' }),
  })
  .meta({
    description:
      'Which kinds of your public pages search engines may index, one switch per kind, all off by default. A page is offered only when its item is public and its switch is on; unlisted, followers-only and private items never are. Every other page under `/u/` stays `noindex`.',
    id: 'SearchIndexing',
  })

export type SearchIndexing = z.infer<typeof searchIndexingSchema>

export const defaultSearchIndexing = {
  articles: false,
  challenges: false,
  dashboards: false,
  exercises: false,
  posts: false,
  profile: false,
} as const satisfies SearchIndexing

export const syncStaleDaysValueSchema = z.number().int().min(0).max(365)

export const strengthRestLengthsSeconds = [60, 90, 120, 150, 180, 240, 300] as const
export const defaultStrengthRestSeconds = 120

export const defaultStrengthPlanReminderTime = '07:00'

/** The hold timer of an exercise that has none of its own, until the user sets `strength_hold_timer`. */
export const defaultStrengthHoldTimer: Timer = {
  at_length: 'keep_going',
  bells: [],
  count_in_s: 5,
  count_in_ticks: true,
  end_sound: { sound: 'gong', strikes: 1 },
  id: '00000000-0000-4000-8000-000000002454',
  length_s: null,
  start_sound: { sound: 'beep', strikes: 1 },
  vibrate: false,
}
export const strengthWeightUnits = ['kg', 'lb'] as const
export type StrengthWeightUnit = (typeof strengthWeightUnits)[number]
export const defaultStrengthWeightUnit: StrengthWeightUnit = 'kg'
export const strengthWeightStepsByUnit = {
  kg: [0.5, 1, 2.5, 5],
  lb: [1, 2.5, 5, 10],
} as const satisfies Record<StrengthWeightUnit, readonly number[]>
export const defaultStrengthWeightSteps = { kg: 2.5, lb: 5 } as const satisfies Record<
  StrengthWeightUnit,
  number
>
export const effectiveStrengthWeightStep = (
  step: number | null | undefined,
  unit: StrengthWeightUnit,
): number =>
  step != null && (strengthWeightStepsByUnit[unit] as readonly number[]).includes(step)
    ? step
    : defaultStrengthWeightSteps[unit]
/** Every step either unit offers; the input takes any of them whatever the unit. */
export const strengthWeightSteps = [0.5, 1, 2.5, 5, 10] as const
export const defaultStrengthWeightStep = defaultStrengthWeightSteps.kg

const strengthRestSecondsInputSchema = z
  .number()
  .int()
  .refine((v) => (strengthRestLengthsSeconds as readonly number[]).includes(v), {
    message: `The rest length must be one of ${strengthRestLengthsSeconds.join(', ')} seconds`,
  })

const strengthWeightStepInputSchema = z
  .number()
  .refine((v) => (strengthWeightSteps as readonly number[]).includes(v), {
    message: `The weight step must be one of ${strengthWeightSteps.join(', ')}`,
  })

export const updateSettingsInputSchema = z
  .object({
    app_tabs: appTabsSchema
      .nullable()
      .optional()
      .meta({
        description: `The places on the Android app's bottom bar before More, in order, at most ${MAX_APP_TABS}: menu paths (/ is Home) and the app's own screens app:sync, app:live and app:account, e.g. ["/", "/meals", "app:sync"]; the app opens on the first; the whole list is replaced ([] leaves only More, null goes back to the usual ones)`,
      }),
    birth_date: birthDateSchema.nullable().optional().meta({
      description: 'Birth date (set to null to clear)',
    }),
    calendars: calendarsInputSchema.nullable().optional().meta({
      description:
        'The whole list of calendars, each with a unique name, an ICS URL and an optional user name and password (set to null to clear all). A calendar left out is removed. One sent without its URL keeps the stored URL of the calendar with its `ref` and name (or only its name, when `ref` is left out too), and one sent without its password keeps the stored password while its URL and user name are the same.',
    }),
    dashboard: dashboardConfigSchema.nullable().optional().meta({
      description: 'Dashboard configuration (set to null to reset to defaults)',
    }),
    display_name: displayNameInputSchema.nullable().optional().meta({
      description:
        'Name shown on your profile and posts, in the feed and to followers on other servers (at most 100 characters, no control or bidirectional formatting characters; null or an empty string for none, which shows your username)',
    }),
    goals: goalsSchema.nullable().optional().meta({
      description: 'Goals (set to null to reset to defaults, empty array to clear all)',
    }),
    goal_streak_reminders: goalStreakRemindersInputSchema.nullable().optional().meta({
      description:
        'When the goal streak notifications come: `morning` and `last_call` local times, each null for none, `morning` earlier than `last_call` when both are set (set to null to reset to 07:00 and 18:00)',
    }),
    hidden_pages: hiddenPagesSchema.nullable().optional().meta({
      description:
        'Menu paths to leave out of the menus, e.g. ["/meals", "/strength"]; the whole list is replaced (set to null or [] to show every page again)',
    }),
    hr_zone_start: hrZoneThresholdsSchema.nullable().optional().meta({
      description: 'Custom HR zone thresholds (set to null to clear)',
    }),
    hr_zone_source: hrZoneSourceChoiceSchema.nullable().optional().meta({
      description:
        'Follow the heart rate zones Garmin reports (`garmin`; only when `garmin_hr_zones` is set), or null to use your custom zones, else age-based or default ones. Your custom zones are kept either way.',
    }),
    item_icons: itemIconsSchema.nullable().optional().meta({
      description:
        'Icons for timeline items, merged into the stored map, keyed activity:<activity type name>, category:<screen time category id>, exercise:<exercise name> or meal:<meal type>; a name key from before is re-keyed by id when it matches an item. An empty string clears an icon; null clears all',
    }),
    energy_source: energySourceSchema.nullable().optional().meta({
      description:
        "Where calories are read from: `aurboda` (Aurboda's calculation from heart rate), `garmin`, `health_connect` or `apple_health` (that provider's daily totals). Training load and an activity's own calories keep Aurboda's calculation (set to null to reset to the default, aurboda)",
    }),
    feed_default_tags: z.array(hashtagInputSchema).max(maxPostTags).nullable().optional().meta({
      description:
        'Hashtags every feed post gets automatically, e.g. `["aurboda"]` (stored lowercase without `#`; empty for none; set to null to reset to `["aurboda"]`)',
    }),
    feed_type_tag: z.boolean().nullable().optional().meta({
      description:
        "Whether a shared activity also gets its type as a hashtag (e.g. `#running`), an exercise share the exercise's name and a challenge share `#challenge` (set to null to reset to the default, true)",
    }),
    ffmi_ignored_sources: ffmiIgnoredSourcesSchema.nullable().optional().meta({
      description:
        'Sources whose body fat and lean body mass the fat-free mass index leaves out; the whole list is replaced (set to null or [] to use every source)',
    }),
    food_sensitivity_map: foodSensitivityMapSchema.nullable().optional().meta({
      description: 'Food-to-sensitivity mapping (set to null to clear)',
    }),
    meal_slots: mealSlotsSchema.nullable().optional().meta({
      description: 'Configured meal slots for quick-logging (set to null to clear)',
    }),
    journal_context: journalContextItemsSchema.nullable().optional().meta({
      description:
        'The journal context line: the figures shown under a journal entry for its day, in order; the whole list is replaced (set to null to reset to the default, none)',
    }),
    journal_strip_metadata: z.boolean().nullable().optional().meta({
      description:
        'Remove the metadata (such as when and where a picture was taken) from pictures added to the Journal from now on. Recordings are always stored as they are. Default false: pictures keep it (set to null to reset to the default).',
    }),
    lastfm_username: lastFmUsernameSchema.nullable().optional().meta({
      description: 'Last.fm username for scrobble sync (set to null to clear)',
    }),
    maf_hr: mafHrSchema.nullable().optional().meta({
      description:
        'Low-HR / MAF ceiling in bpm (180 − age with the Maffetone adjustments). When unset the zone-2 upper bound is used (set to null to clear)',
    }),
    manually_approve_followers: z.boolean().nullable().optional().meta({
      description:
        'When true, incoming follows are held as pending requests you approve or reject; when false (default), anyone can follow you automatically (set to null to reset to the default).',
    }),
    onboarding_dismissed_at: iso8601DateTimeSchema.nullable().optional().meta({
      description:
        'When the dashboard "Get started" guide was hidden; the guide stays hidden while set (set to null to show it again)',
    }),
    onboarding_manual_done: z.array(onboardingStepIdSchema).nullable().optional().meta({
      description:
        'Get-started steps the user marked as done by hand, for steps Aurboda cannot detect by itself, and `focus` once the menu was tailored in the guide (set to null to clear)',
    }),
    pinned_pages: pinnedPagesSchema
      .nullable()
      .optional()
      .meta({
        description: `Menu paths to pin to the top of the menus, in order, at most ${MAX_PINNED_PAGES}, e.g. ["/meals", "/strength"]; the whole list is replaced (set to null or [] to unpin all)`,
      }),
    report_import_mapping: reportImportMappingSchema.nullable().optional().meta({
      description:
        'The column mapping the lab report import remembers from the last import (set to null to forget it)',
    }),
    rescue_time_key: rescueTimeKeySchema.nullable().optional().meta({
      description:
        'RescueTime API key (set to null to clear). Write-only: the settings answer only says whether one is set, as `rescue_time_key_set`.',
    }),
    search_indexing: searchIndexingSchema.partial().strict().optional().meta({
      description:
        'Which kinds of your public pages search engines may index: any of `profile`, `articles`, `posts`, `dashboards`, `challenges`, `exercises`, each true or false; the keys left out keep their value, e.g. `{ "articles": true }`',
    }),
    sensitivity_areas: sensitivityAreasSchema.nullable().optional().meta({
      description: 'Sensitivity areas to track in meals (set to null to clear)',
    }),
    sex: biologicalSexSchema.nullable().optional().meta({
      description: 'Biological sex for calorie calculation (set to null to clear)',
    }),
    sleep_need_minutes: sleepNeedMinutesSchema.nullable().optional().meta({
      description:
        'How much sleep you need per night, in minutes (180–720); sleep debt is judged against it (set to null to reset to the default, 480)',
    }),
    strength_plan_reminder_time: z
      .string()
      .regex(reminderTimeOfDayRe, 'Must be HH:MM in five-minute steps')
      .nullable()
      .optional()
      .meta({
        description:
          'Local time (HH:MM, five-minute steps) of the reminder of a strength workout planned for the day (set to null to reset to 07:00)',
      }),
    strength_hold_timer: timerInputSchema.nullable().optional().meta({
      description:
        "The hold timer of an exercise that has none of its own (a count-in, a start sound, bells, an end sound at the hold's goal): `length_s` and `at_length` are stored but not used, as the goal comes from the set. The server fills a missing id (set to null to reset to the default: a 5 s count-in with ticks, a beep to start and a gong at the goal)",
    }),
    strength_rest_seconds: strengthRestSecondsInputSchema
      .nullable()
      .optional()
      .meta({
        description: `The rest after a logged set in a live strength session, in seconds: one of ${strengthRestLengthsSeconds.join(', ')} (set to null to reset to the default, ${defaultStrengthRestSeconds})`,
      }),
    strength_rest_sound: timerSoundSchema.nullable().optional().meta({
      description:
        'The sound played when the rest of a live strength session ends (set to null for none, the default: it only vibrates)',
    }),
    strength_weight_step: strengthWeightStepInputSchema
      .nullable()
      .optional()
      .meta({
        description: `How much the weight buttons of a strength set add or take away, in the weight unit (kg or lb): one of ${strengthWeightSteps.join(', ')} (set to null to reset to the default, ${defaultStrengthWeightSteps.kg} for kg, ${defaultStrengthWeightSteps.lb} for lb)`,
      }),
    strength_weight_unit: z.enum(strengthWeightUnits).nullable().optional().meta({
      description:
        'The weight unit the strength pages show and take: kg or lb. Stored weights stay in kg everywhere, the API included (set to null to reset to the default, kg)',
    }),
    tag_icons: tagIconsSchema.nullable().optional().meta({
      description: 'Tag icon mappings (deprecated, use item_icons instead; set to null to clear all)',
    }),
    tag_mappings: tagMappingsSchema.nullable().optional().meta({
      description: 'Tag name mappings (set to null to clear all)',
    }),
    timeline_show_replies: z.boolean().nullable().optional().meta({
      description:
        "When true, followed actors' replies show as their own home-timeline cards whatever they answer; when false (default), replies to posts that aren't in your timeline are hidden — replies to your own posts, posts mentioning you, and replies within a thread you already see always appear (set to null to reset to the default).",
    }),
    timeline_daily_metrics: timelineDailyMetricsSchema.nullable().optional().meta({
      description:
        'Daily metrics the Timeline draws as tracks under its Metrics lane when it shows more than three days (set to null to reset to the default, resting_heart_rate)',
    }),
    training_load: trainingLoadSettingsSchema.nullable().optional().meta({
      description: 'Training load (Banister model) parameters (set to null to reset to defaults)',
    }),
    tz: ianaTimezoneSchema.nullable().optional().meta({
      description:
        "Time zone (IANA, e.g. Europe/Stockholm) that reminders and daily figures follow. Setting it without tz_follows_device also turns tz_follows_device off, so the Android app no longer replaces it with the phone's zone (set to null to clear, which means UTC, and to follow the phone again)",
    }),
    tz_follows_device: z.boolean().nullable().optional().meta({
      description:
        "When true (the default), the Android app's sync sets tz from the phone; when false, the phone's zone is ignored and tz stays as set (set to null to reset to the default, true)",
    }),
    garmin_disabled_data_types: z.array(garminDataTypeSchema).nullable().optional().meta({
      description: 'Garmin data types to skip during sync (set to null to clear, enabling all)',
    }),
    gravl_api_token: gravlApiTokenSchema.nullable().optional().meta({
      description:
        'Gravl personal access token (set to null to clear). Ignored for sync while an OAuth grant exists.',
    }),
    sync_intervals: syncIntervalsSchema.nullable().optional().meta({
      description:
        'Background sync poll intervals in minutes per provider (set to null to reset to server defaults)',
    }),
    sync_stale_days: z
      .partialRecord(staleAlertSourceIdSchema, syncStaleDaysValueSchema.nullable())
      .nullable()
      .optional()
      .meta({
        description:
          'Per data source, after how many days without new data a sync_stale notification is raised (0 turns it off for that source; a key set to null goes back to its default, 3 days for pulled sources and 7 for pushed ones). Keys left out keep their value; set the whole field to null to reset every source. For android_app it is also how long one app may send none of a type of data it usually writes to Health Connect.',
      }),
    home_assistant_url: homeAssistantUrlSchema.nullable().optional().meta({
      description: 'Home Assistant base URL, as reachable from the Aurboda server (set to null to clear)',
    }),
    home_assistant_token: homeAssistantTokenSchema.nullable().optional().meta({
      description:
        'Home Assistant long-lived access token (set to null to clear). Write-only: never returned by the settings API. Cleared when home_assistant_url moves to another origin without a new token in the same update.',
    }),
    home_assistant_entity_id: homeAssistantEntityIdSchema.nullable().optional().meta({
      description:
        'Home Assistant device_tracker.* or person.* entity to pull locations from (set to null to clear)',
    }),
    weather_enabled: z.boolean().nullable().optional().meta({
      description:
        'Fetch the hourly weather where you were from Open-Meteo, sending only your coordinates rounded to 0.1° (about 11 km). Default false: nothing is fetched (set to null to reset to the default).',
    }),
  })
  .meta({ id: 'UpdateSettingsInput' })

export type UpdateSettingsInput = z.infer<typeof updateSettingsInputSchema>

export const garminPersonalKeyStatusSchema = z
  .object({
    available: z.boolean().meta({
      description: 'Whether this server lets users connect a Garmin Personal API key (admin setting)',
    }),
    connected: z.boolean().meta({ description: 'Whether a Garmin Personal API key is stored' }),
    expires_at: dateOnlySchema.nullable().meta({
      description: 'The expiry date entered with the key, or null when no key is stored',
    }),
    refused: z.boolean().meta({ description: 'Whether Garmin refused the stored key (it needs replacing)' }),
  })
  .meta({ description: 'Status of the Garmin Personal API key connection', id: 'GarminPersonalKeyStatus' })

export type GarminPersonalKeyStatus = z.infer<typeof garminPersonalKeyStatusSchema>

export const garminHistoryStatusSchema = z
  .object({
    requested_back_to: iso8601DateTimeSchema.nullable().meta({
      description:
        'The start of the oldest window Garmin has answered a history request for, or null when none has been answered',
    }),
    status: z
      .enum([
        'not_started',
        'requesting',
        'complete',
        'partial',
        'unavailable',
        'not_shared',
        'nothing_arrived',
      ])
      .meta({
        description:
          'How asking Garmin for the data from before the connection went: not_started (not asked yet), requesting (asking, window by window), complete (every kind of data was asked for as far back as Aurboda goes), partial (Garmin refused some of it), unavailable (Garmin accepted none of it), not_shared (the user did not share historical data when connecting), nothing_arrived (Garmin accepted the requests but no older data came)',
      }),
  })
  .meta({
    description:
      'The history (backfill) Aurboda asks Garmin for through Connect with Garmin; the data itself arrives as ordinary pushes',
    id: 'GarminHistoryStatus',
  })

export type GarminHistoryStatus = z.infer<typeof garminHistoryStatusSchema>

export const garminOAuthStatusSchema = z
  .object({
    available: z.boolean().meta({
      description:
        'Whether this server has Garmin Connect Developer Program credentials (Connect with Garmin)',
    }),
    connected: z.boolean().meta({ description: 'Whether Garmin is connected through Connect with Garmin' }),
    delivers: z.array(garminDataTypeSchema).meta({
      description:
        'The data types Connect with Garmin delivers right now; the automatic sync leaves them to it and fetches the rest through the login or key',
    }),
    history: garminHistoryStatusSchema,
    last_received_at: iso8601DateTimeSchema.nullable().meta({
      description: 'When Garmin last pushed data for this user, or null when nothing has arrived yet',
    }),
    needs_reconnect: z.boolean().meta({
      description: 'Whether Garmin refused to renew the connection, so the user has to connect again',
    }),
    permissions: z.array(z.string()).meta({
      description:
        'What the user shares with Aurboda, as Garmin reports it (HEALTH_EXPORT, ACTIVITY_EXPORT, ...)',
    }),
  })
  .meta({ description: 'Status of the Connect with Garmin (OAuth) connection', id: 'GarminOAuthStatus' })

export type GarminOAuthStatus = z.infer<typeof garminOAuthStatusSchema>

export const garminDataSourceSchema = z.enum(['push', 'session', 'personal_key']).meta({
  description:
    'The connection a Garmin data type comes through: push (Connect with Garmin delivers it), session (fetched through the Garmin login) or personal_key (fetched with the Personal API key)',
  id: 'GarminDataSource',
})

export type GarminDataSource = z.infer<typeof garminDataSourceSchema>

export const garminDataSourcesSchema = z.partialRecord(garminDataTypeSchema, garminDataSourceSchema).meta({
  description:
    'For each Garmin data type, the connection it comes through right now; a type no connection brings is left out',
  id: 'GarminDataSources',
})

export type GarminDataSources = z.infer<typeof garminDataSourcesSchema>

export const userSettingsResponseSchema = baseResponseSchema
  .extend({
    app_tabs: appTabsSchema.default([...DEFAULT_APP_TABS]).meta({
      description:
        "The places on the Android app's bottom bar before More, in order; the app opens on the first, and one that is also in hidden_pages does not show there",
    }),
    birth_date: z.string().nullable().default(null).meta({ description: 'Birth date in YYYY-MM-DD format' }),
    calendars: calendarsSchema.default([]).meta({
      description:
        'The calendars added by ICS URL, by name, host and `ref`; the URLs and passwords are never returned. The list can be sent back as it is in an update, which keeps them.',
    }),
    dashboard: dashboardConfigSchema
      .nullable()
      .default(null)
      .meta({ description: 'Custom dashboard configuration (null = use default)' }),
    display_name: z.string().nullable().default(null).meta({
      description:
        'Name shown on your profile and posts, in the feed and to followers on other servers; null for none (your username is shown)',
    }),
    energy_source: energySourceSchema.default('aurboda').meta({
      description:
        "Where calories are read from: Aurboda's calculation from heart rate, or a provider's daily totals (training load and an activity's own calories keep Aurboda's calculation)",
    }),
    feed_default_tags: z
      .array(z.string())
      .default([...defaultFeedTags])
      .meta({ description: 'Hashtags every feed post gets automatically (lowercase, without `#`)' }),
    feed_type_tag: z.boolean().default(true).meta({
      description:
        "Whether a shared activity also gets its type as a hashtag (an exercise share the exercise's name, a challenge share `#challenge`)",
    }),
    ffmi_ignored_sources: ffmiIgnoredSourcesSchema.default([]).meta({
      description:
        'Sources whose body fat and lean body mass the fat-free mass index leaves out (empty = every source counts)',
    }),
    food_sensitivity_map: foodSensitivityMapSchema
      .default({})
      .meta({ description: 'Food-to-sensitivity mapping' }),
    garmin_connected: z.boolean().default(false).meta({
      description: 'Whether Garmin is connected, by login session, Personal API key or Connect with Garmin',
    }),
    garmin_session_connected: z
      .boolean()
      .default(false)
      .meta({ description: 'Whether Garmin is connected by a Garmin Connect login session' }),
    garmin_personal_key: garminPersonalKeyStatusSchema.default({
      available: true,
      connected: false,
      expires_at: null,
      refused: false,
    }),
    garmin_oauth: garminOAuthStatusSchema.default({
      available: false,
      connected: false,
      delivers: [],
      history: { requested_back_to: null, status: 'not_started' },
      last_received_at: null,
      needs_reconnect: false,
      permissions: [],
    }),
    garmin_disabled_data_types: z
      .array(garminDataTypeSchema)
      .default([])
      .meta({ description: 'Garmin data types currently disabled for sync' }),
    garmin_data_sources: garminDataSourcesSchema.default({}),
    garmin_hr_zones: hrZoneThresholdsSchema.nullable().default(null).meta({
      description:
        'The zones Garmin last reported for your account (Personal API key), or null; offered as a source only when set',
    }),
    goal_streak_reminders: goalStreakRemindersSchema.default({ ...defaultGoalStreakReminders }).meta({
      description: 'When the goal streak notifications come: the morning plan and the last call, local times',
    }),
    goals: goalsSchema.meta({ description: 'User goals for tracking metrics' }),
    hidden_pages: hiddenPagesSchema.default([]).meta({
      description:
        'Menu paths hidden from the menus (empty = every page shows); Home, Settings, Help, Notifications and the admin pages always show',
    }),
    hr_zone_start: hrZoneThresholdsSchema.meta({ description: 'Effective HR zone thresholds' }),
    hr_zone_start_source: hrZoneSourceSchema.default('default').meta({
      description:
        "Where the effective HR zone thresholds come from: Garmin's zones when you chose them and Garmin reported some, else your custom zones, else age-based from your birth date, else the default",
    }),
    hr_zone_source: hrZoneSourceChoiceSchema.nullable().default(null).meta({
      description:
        "The zone source you chose: `garmin` to follow Garmin's zones, or null for your custom zones, else age-based or default ones",
    }),
    is_admin: z.boolean().optional().meta({
      description: 'Whether you are an admin of this server (read-only; the app shows admin pages by it)',
    }),
    item_icons: itemIconsSchema.default({}).meta({
      description:
        'Icons for timeline items, keyed activity:<activity type name>, category:<screen time category id>, exercise:<exercise name> or meal:<meal type> (-> emoji/URL); name keys from before may still be present',
    }),
    journal_context: journalContextItemsSchema.default([]).meta({
      description: 'The journal context line: the figures shown under a journal entry for its day, in order',
    }),
    journal_strip_metadata: z.boolean().default(false).meta({
      description:
        'Remove the metadata (such as when and where a picture was taken) from pictures added to the Journal from now on. Recordings are always stored as they are.',
    }),
    lastfm_configured: z
      .boolean()
      .default(false)
      .meta({ description: 'Whether Last.fm API key is configured on server' }),
    lastfm_username: z
      .string()
      .nullable()
      .default(null)
      .meta({ description: 'Last.fm username for scrobble sync' }),
    maf_hr: mafHrSchema.nullable().default(null).meta({
      description: 'Low-HR / MAF ceiling in bpm; null when unset (the zone-2 upper bound is used)',
    }),
    manually_approve_followers: z.boolean().default(false).meta({
      description: 'Whether incoming follows are held for manual approval (locked account)',
    }),
    meal_slots: mealSlotsSchema.default([]).meta({ description: 'Configured meal slots for quick-logging' }),
    onboarding_dismissed_at: z.string().nullable().default(null).meta({
      description: 'When the dashboard "Get started" guide was hidden (ISO 8601), or null while it shows',
    }),
    onboarding_manual_done: z.array(onboardingStepIdSchema).default([]).meta({
      description:
        'Get-started steps the user marked as done by hand, and `focus` once the menu was tailored in the guide',
    }),
    oura_configured: z
      .boolean()
      .default(false)
      .meta({ description: 'Whether Oura OAuth is configured on server' }),
    oura_connected: z.boolean().default(false).meta({ description: 'Whether Oura is connected via OAuth' }),
    gravl_configured: z.boolean().default(false).meta({
      description: 'Whether a Gravl OAuth app is configured on the server (enables "Connect Gravl")',
    }),
    gravl_connection: z.enum(['oauth', 'token']).nullable().default(null).meta({
      description: 'How Gravl is connected: an OAuth grant, a personal token, or null when not connected',
    }),
    withings_configured: z.boolean().default(false).meta({
      description: 'Whether a Withings OAuth app is configured on the server (enables "Connect Withings")',
    }),
    withings_connected: z
      .boolean()
      .default(false)
      .meta({ description: 'Whether Withings is connected via OAuth' }),
    home_assistant_url: z.string().nullable().default(null).meta({ description: 'Home Assistant base URL' }),
    home_assistant_entity_id: z
      .string()
      .nullable()
      .default(null)
      .meta({ description: 'Home Assistant entity locations are pulled from' }),
    home_assistant_token_set: z.boolean().default(false).meta({
      description:
        'Whether a Home Assistant access token is stored (the settings API never returns the token itself)',
    }),
    pinned_pages: pinnedPagesSchema.default([]).meta({
      description:
        'Menu paths pinned to the top of the menus, in the order they show (empty = none); one that is also in hidden_pages does not show there',
    }),
    report_import_mapping: reportImportMappingSchema.nullable().default(null).meta({
      description:
        'The column mapping of the last spreadsheet import of lab reports, to start the next one from (null before the first)',
    }),
    rescue_time_key_set: z.boolean().default(false).meta({
      description: 'Whether a RescueTime API key is stored (the settings API never returns the key itself)',
    }),
    strava_connected: z
      .boolean()
      .default(false)
      .meta({ description: 'Whether Strava is connected via OAuth' }),
    strava_configured: z
      .boolean()
      .default(false)
      .meta({ description: 'Whether Strava OAuth is configured on server' }),
    dropbox_connected: z
      .boolean()
      .default(false)
      .meta({ description: 'Whether a Dropbox account is connected via OAuth' }),
    dropbox_configured: z.boolean().default(false).meta({
      description: 'Whether a Dropbox app is configured on the server (enables "Connect Dropbox")',
    }),
    wahoo_connected: z
      .boolean()
      .default(false)
      .meta({ description: 'Whether a Wahoo account is connected via OAuth' }),
    wahoo_configured: z.boolean().default(false).meta({
      description: 'Whether a Wahoo app is configured on the server (enables "Connect Wahoo")',
    }),
    nextcloud_connected: z
      .boolean()
      .default(false)
      .meta({ description: 'Whether a Nextcloud account is connected' }),
    search_indexing: searchIndexingSchema.default({ ...defaultSearchIndexing }).meta({
      description: 'Which kinds of your public pages search engines may index (all false by default)',
    }),
    sensitivity_areas: sensitivityAreasSchema
      .default([])
      .meta({ description: 'Sensitivity areas to track in meals' }),
    sync_intervals: syncIntervalsSchema.default({}).meta({
      description: 'Background sync poll intervals in minutes per provider (empty = server defaults)',
    }),
    sync_stale_days: z
      .record(staleAlertSourceIdSchema, syncStaleDaysValueSchema)
      .default(effectiveSyncStaleDays({}))
      .meta({
        description:
          'Effective days without new data before sync_stale is raised, per data source (0 = off); android_app also covers one app or type of data in Health Connect',
      }),
    sex: biologicalSexSchema
      .nullable()
      .default(null)
      .meta({ description: 'Biological sex for calorie calculation' }),
    sleep_need_minutes: sleepNeedMinutesSchema.default(defaultSleepNeedMinutes).meta({
      description: 'How much sleep you need per night, in minutes; sleep debt is judged against it',
    }),
    strength_plan_reminder_time: z.string().default(defaultStrengthPlanReminderTime).meta({
      description: 'Local time of the planned strength workout reminder',
    }),
    strength_hold_timer: timerSchema.default({ ...defaultStrengthHoldTimer }).meta({
      description:
        'The hold timer of an exercise that has none of its own; its `length_s` and `at_length` are not used, as the goal comes from the set',
    }),
    strength_rest_seconds: z.number().int().default(defaultStrengthRestSeconds).meta({
      description: 'The rest after a logged set in a live strength session, in seconds',
    }),
    strength_rest_sound: timerSoundSchema.nullable().default(null).meta({
      description: 'The sound played when the rest of a live strength session ends; null for none',
    }),
    strength_weight_step: z
      .number()
      .default(defaultStrengthWeightStep)
      .meta({
        description: `How much the weight buttons of a strength set add or take away, in the weight unit (kg or lb); unset, ${defaultStrengthWeightSteps.kg} for kg and ${defaultStrengthWeightSteps.lb} for lb`,
      }),
    strength_weight_unit: z.enum(strengthWeightUnits).default(defaultStrengthWeightUnit).meta({
      description:
        'The weight unit the strength pages show and take: kg or lb. Stored weights stay in kg everywhere, the API included',
    }),
    tag_icons: tagIconsSchema.default({}).meta({
      description: 'Tag icon mappings (deprecated, use item_icons)',
    }),
    tag_mappings: tagMappingsSchema
      .default({})
      .meta({ description: 'Tag name mappings from UUIDs to display names' }),
    timeline_show_replies: z.boolean().default(false).meta({
      description:
        "Whether followed actors' replies to posts that aren't in your timeline show as their own home-timeline cards (replies to you, mentions of you, and replies within a thread you already see always show)",
    }),
    timeline_daily_metrics: timelineDailyMetricsSchema.default([...defaultTimelineDailyMetrics]).meta({
      description: 'Daily metrics the Timeline draws as tracks when it shows more than three days',
    }),
    training_load: trainingLoadSettingsSchema
      .nullable()
      .default(null)
      .meta({ description: 'Training load (Banister model) parameters (null = defaults)' }),
    tz: z.string().nullable().default(null).meta({
      description:
        'User time zone (IANA). Set from the browser or in Settings on the web, and from the phone by the Android app while tz_follows_device is true; null means UTC.',
    }),
    tz_follows_device: z.boolean().default(true).meta({
      description:
        "Whether the Android app's sync sets tz from the phone's time zone; false once a zone is chosen by hand",
    }),
    weather_enabled: z.boolean().default(false).meta({
      description:
        'Whether the hourly weather where you were is fetched from Open-Meteo (coordinates rounded to 0.1°)',
    }),
  })
  .meta({ id: 'UserSettingsResponse' })

export type UserSettingsResponse = z.infer<typeof userSettingsResponseSchema>

export const menuSettingsResponseSchema = baseResponseSchema
  .extend({
    app_tabs: appTabsSchema.default([...DEFAULT_APP_TABS]).meta({
      description:
        "The places on the Android app's bottom bar before More, in order; the app opens on the first, and one that is also in hidden_pages does not show there",
    }),
    hidden_pages: hiddenPagesSchema.default([]).meta({
      description:
        'Menu paths hidden from the menus (empty = every page shows); Home, Settings, Help, Notifications and the admin pages always show',
    }),
    is_admin: z
      .boolean()
      .optional()
      .meta({ description: 'Whether you are an admin of this server (read-only)' }),
    pinned_pages: pinnedPagesSchema.default([]).meta({
      description:
        'Menu paths pinned to the top of the menus, in the order they show (empty = none); one that is also in hidden_pages does not show there',
    }),
  })
  .meta({
    description:
      "What the menus need from the user settings: the hidden and pinned pages, the places on the Android app's bottom bar and whether you are an admin",
    id: 'MenuSettingsResponse',
  })

export type MenuSettingsResponse = z.infer<typeof menuSettingsResponseSchema>

export const uploadIconResponseSchema = baseResponseSchema
  .extend({
    id: z.string().uuid().optional().meta({ description: 'Icon ID' }),
    url: z.string().optional().meta({
      description: 'Path of the icon, `/api/icons/{user}/{id}`, to use as a value in item_icons',
    }),
  })
  .meta({ description: 'The stored icon', id: 'UploadIconResponse' })

export type UploadIconResponse = z.infer<typeof uploadIconResponseSchema>
