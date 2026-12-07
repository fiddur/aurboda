import type { DashboardConfig, FitnessScorecardShow } from '@aurboda/api-spec'

export const setVisibleToVisitors = (
  config: DashboardConfig,
  widgetId: string,
  visible: boolean,
): DashboardConfig => ({
  ...config,
  sections: config.sections.map((section) => ({
    ...section,
    widgets: section.widgets.map((widget) => {
      if (widget.id !== widgetId) return widget
      if (widget.type === 'day_overview') {
        return { ...widget, config: { ...widget.config, visible_to_visitors: visible } }
      }
      if (widget.type === 'recent_activities') {
        return { ...widget, config: { ...widget.config, visible_to_visitors: visible } }
      }
      if (widget.type === 'fitness_scorecard') {
        return { ...widget, config: { ...widget.config, visible_to_visitors: visible } }
      }
      return widget
    }),
  })),
})

const fitnessScorecardShown: Record<FitnessScorecardShow, string> = {
  areas: ', your area scores',
  score: '',
  tests: ", your area scores and every test's value",
}

export const fitnessScorecardVisitorWarning = (show: FitnessScorecardShow = 'areas'): string =>
  `Visitors will see your fitness score${fitnessScorecardShown[show]}.`
