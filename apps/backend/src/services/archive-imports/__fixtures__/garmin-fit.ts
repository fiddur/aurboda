import { Encoder, Profile } from '@garmin/fitsdk'

const semicircles = (degrees: number): number => Math.round((degrees * 2 ** 31) / 180)

export interface TestActivityFit {
  start: Date
  seconds?: number
  sport?: string
  subSport?: string
  serialNumber?: number
  /** One record a second from the start, each with a position. */
  heartRates?: number[]
}

/** A small activity FIT file as a Garmin device writes it: file id, records, one lap and one session. */
export const encodeActivityFit = ({
  heartRates = [120, 125, 130],
  seconds = 600,
  serialNumber = 3_456_789_012,
  sport = 'running',
  start,
  subSport = 'generic',
}: TestActivityFit): Uint8Array => {
  const at = (offset: number) => new Date(start.getTime() + offset * 1000)
  const encoder = new Encoder()
  encoder.onMesg(Profile.MesgNum.FILE_ID, {
    manufacturer: 'garmin',
    product: 1,
    serialNumber,
    timeCreated: start,
    type: 'activity',
  } as never)
  heartRates.forEach((heartRate, i) => {
    encoder.onMesg(Profile.MesgNum.RECORD, {
      heartRate,
      positionLat: semicircles(57.7 + i / 10_000),
      positionLong: semicircles(11.97),
      timestamp: at(i),
    } as never)
  })
  encoder.onMesg(Profile.MesgNum.LAP, {
    startTime: start,
    timestamp: at(seconds),
    totalElapsedTime: seconds,
  } as never)
  encoder.onMesg(Profile.MesgNum.SESSION, {
    avgHeartRate: 125,
    maxHeartRate: 130,
    sport,
    startTime: start,
    subSport,
    timestamp: at(seconds),
    totalAscent: 12,
    totalCalories: 321,
    totalDistance: 2500,
    totalElapsedTime: seconds,
  } as never)
  return encoder.close()
}

/** A FIT file without an activity, like the monitoring and settings files among the uploads. */
export const encodeMonitoringFit = (time: Date): Uint8Array => {
  const encoder = new Encoder()
  encoder.onMesg(Profile.MesgNum.FILE_ID, {
    manufacturer: 'garmin',
    product: 1,
    serialNumber: 3_456_789_012,
    timeCreated: time,
    type: 'monitoringB',
  } as never)
  return encoder.close()
}
