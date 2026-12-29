import type {
  AddMetricBody,
  AddMetricResponse,
  LatestSleep,
  LatestSleepResponse,
  PeriodSummaryQuery,
  PeriodSummaryResponse,
  MeasurementKeyQuery,
  MeasurementsPage,
  MeasurementsQuery,
  MeasurementsResponse,
  MetricList,
  MetricListResponse,
  QueryMetricsBucketedQuery,
  QueryMetricsBucketedResponse,
  QueryMetricsQuery,
  QueryMetricsResponse,
  SleepDebt,
  SleepDebtQuery,
  SleepDebtResponse,
  UpdateMeasurementBody,
  UpdateMeasurementResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'
import { browserTz } from './client'

export const fetchHeartRate = async (start: Date, end: Date): Promise<[Date, number][]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/heart_rate`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map(({ time, value }) => [new Date(time), value])
}

export const fetchHrv = async (start: Date, end: Date): Promise<[Date, number][]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/hrv_rmssd`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map(({ time, value }) => [new Date(time), value])
}

export const fetchStress = async (start: Date, end: Date): Promise<[Date, number][]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/stress_level`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map(({ time, value }) => [new Date(time), value])
}

export const fetchHrvSleep = async (start: Date, end: Date): Promise<[Date, number][]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/hrv_sleep`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map(({ time, value }) => [new Date(time), value])
}

export { periodStatsValue } from './periodSummary'

export const fetchPeriodSummary = async (
  start: Date,
  end: Date,
  metrics: string[],
): Promise<PeriodSummaryResponse> => {
  const { token } = auth.value
  const params: PeriodSummaryQuery = {
    end: end.toISOString(),
    metrics: metrics.join(','),
    start: start.toISOString(),
  }
  const response = await axios.get<PeriodSummaryResponse>(`${API_URL}/period-summary`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return response.data
}

// Fetch multiple metrics in time buckets (e.g. 1d for daily Oura scores)
export const fetchBucketedMetrics = async (
  start: Date,
  end: Date,
  metrics?: string[],
  bucket: string = '1d',
  exclude?: string[],
): Promise<QueryMetricsBucketedResponse> => {
  const { token } = auth.value
  const params: QueryMetricsBucketedQuery = {
    bucket: bucket as QueryMetricsBucketedQuery['bucket'],
    end: end.toISOString(),
    start: start.toISOString(),
    tz: browserTz,
    ...(metrics && { metrics: metrics.join(',') }),
    ...(exclude && { exclude: exclude.join(',') }),
  }
  const response = await axios.get<QueryMetricsBucketedResponse>(`${API_URL}/metrics/bucketed`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })
  return response.data
}

export const fetchSleepScores = async (start: Date, end: Date): Promise<[Date, number][]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/sleep_score`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map(({ time, value }) => [new Date(time), value])
}

export const fetchReadinessScores = async (start: Date, end: Date): Promise<[Date, number][]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/readiness_score`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map(({ time, value }) => [new Date(time), value])
}

export const fetchRestingHeartRate = async (start: Date, end: Date): Promise<[Date, number][]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/resting_heart_rate`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map(({ time, value }) => [new Date(time), value])
}

export const fetchSteps = async (start: Date, end: Date): Promise<[Date, number][]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/steps`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map(({ time, value }) => [new Date(time), value])
}

// Fetch time series data for any metric (built-in or custom)
export const fetchMetricTimeSeries = async (
  metric: string,
  start: Date,
  end: Date,
): Promise<[Date, number][]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/${encodeURIComponent(metric)}`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map(({ time, value }) => [new Date(time), value])
}

export interface MetricDataPointWithSource {
  time: Date
  value: number
  source: string
  metric: string
}

export const fetchMetricTimeSeriesWithSource = async (
  metric: string,
  start: Date,
  end: Date,
): Promise<MetricDataPointWithSource[]> => {
  const { token } = auth.value
  const params: QueryMetricsQuery = {
    end: end.toISOString(),
    start: start.toISOString(),
  }
  const response = await axios.get<QueryMetricsResponse>(`${API_URL}/metrics/${encodeURIComponent(metric)}`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })

  return (response.data.data ?? []).map((d) => ({
    metric,
    source: d.source ?? 'manual',
    time: new Date(d.time),
    value: d.value,
  }))
}

export const addMetric = async (body: AddMetricBody): Promise<AddMetricResponse> => {
  const { token } = auth.value
  const response = await axios.post<AddMetricResponse>(`${API_URL}/metrics`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchMetricList = async (): Promise<MetricList> => {
  const { token } = auth.value
  const response = await axios.get<MetricListResponse>(`${API_URL}/metrics`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data.data ?? { groups: [], metrics: [] }
}

export const fetchMeasurements = async (
  metric: string,
  params: MeasurementsQuery,
): Promise<MeasurementsPage> => {
  const { token } = auth.value
  const response = await axios.get<MeasurementsResponse>(
    `${API_URL}/metrics/${encodeURIComponent(metric)}/measurements`,
    { headers: { Authorization: `Bearer ${token}` }, params },
  )
  return response.data.data ?? { measurements: [], metric, next_cursor: null, sources: [], unit: '' }
}

export const updateMeasurement = async (
  metric: string,
  key: MeasurementKeyQuery,
  body: UpdateMeasurementBody,
): Promise<UpdateMeasurementResponse> => {
  const { token } = auth.value
  const response = await axios.patch<UpdateMeasurementResponse>(
    `${API_URL}/metrics/${encodeURIComponent(metric)}`,
    body,
    { headers: { Authorization: `Bearer ${token}` }, params: key },
  )
  return response.data
}

/** Delete a single metric measurement (soft delete). */
export const deleteMetricPoint = async (metric: string, time: string, source: string): Promise<void> => {
  const { token } = auth.value
  await axios.delete(`${API_URL}/metrics/${encodeURIComponent(metric)}`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { source, time },
  })
}

export const fetchLatestSleep = async (): Promise<LatestSleep | null> => {
  const { token } = auth.value
  const response = await axios.get<LatestSleepResponse>(`${API_URL}/latest-sleep`, {
    headers: { Authorization: `Bearer ${token}` },
  })

  return response.data.data ?? null
}

/** Sleep debt per date; without a range, the two weeks up to today. */
export const fetchSleepDebt = async (
  range: Pick<SleepDebtQuery, 'end' | 'start'> = {},
): Promise<SleepDebt> => {
  const { token } = auth.value
  const response = await axios.get<SleepDebtResponse>(`${API_URL}/sleep-debt`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { ...range, tz: browserTz },
  })

  return response.data.data!
}
