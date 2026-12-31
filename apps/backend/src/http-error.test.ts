import { describe, expect, it } from 'vitest'

import {
  errorResponseBody,
  httpError,
  isClientFacingError,
  isHttpError,
  routeErrorMessage,
} from './http-error.ts'
import { NextcloudInputError } from './integrations/nextcloud/errors.ts'

describe('httpError', () => {
  it('creates an Error with the given status and message', () => {
    const err = httpError(404, 'Not found')
    expect(err).toBeInstanceOf(Error)
    expect(err.status).toBe(404)
    expect(err.message).toBe('Not found')
  })

  it('has a stack trace', () => {
    const err = httpError(500, 'boom')
    expect(err.stack).toBeDefined()
  })
})

describe('isHttpError', () => {
  it('returns true for httpError instances', () => {
    expect(isHttpError(httpError(400, 'bad'))).toBe(true)
  })

  it('returns true for errors with a numeric status property', () => {
    const err = Object.assign(new Error('test'), { status: 401 })
    expect(isHttpError(err)).toBe(true)
  })

  it('returns false for plain Error without status', () => {
    expect(isHttpError(new Error('plain'))).toBe(false)
  })

  it('returns false for non-Error objects', () => {
    expect(isHttpError({ status: 400, message: 'not an error' })).toBe(false)
  })

  it('returns false for null/undefined', () => {
    expect(isHttpError(null)).toBe(false)
    expect(isHttpError(undefined)).toBe(false)
  })
})

const pgError = (message: string) =>
  Object.assign(new Error(message), { code: '22P02', routine: 'string_to_uuid', severity: 'ERROR' })

describe('errorResponseBody', () => {
  it('hides a database message behind a generic one', () => {
    expect(errorResponseBody(pgError('invalid input syntax for type uuid: "null"'), 500)).toEqual({
      error: 'Internal server error',
      success: false,
    })
  })

  it('keeps an HttpError message', () => {
    const err = httpError(404, 'Activity not found')
    expect(errorResponseBody(err, err.status)).toEqual({ error: 'Activity not found', success: false })
  })

  it("sends a 4xx HttpError's details beside its message, but never over error or success", () => {
    const err = httpError(400, 'Unknown people: x', {
      error: 'other',
      error_code: 'unknown_people',
      success: true,
    })
    expect(errorResponseBody(err, err.status)).toEqual({
      error: 'Unknown people: x',
      error_code: 'unknown_people',
      success: false,
    })
    expect(errorResponseBody(httpError(500, 'boom', { error_code: 'x' }), 500)).toEqual({
      error: 'boom',
      success: false,
    })
  })

  it('keeps the message of an httpError made for a 5xx', () => {
    expect(errorResponseBody(httpError(503, 'Service unavailable'), 503)).toEqual({
      error: 'Service unavailable',
      success: false,
    })
  })

  it.each([
    ['a plain Error', new Error('connect ECONNREFUSED 10.0.0.5:5432'), 500],
    [
      "another library's error that carries a status",
      Object.assign(new Error('upstream http://10.0.0.5 answered 502'), { status: 502 }),
      502,
    ],
  ])('hides the message of %s behind a generic one', (_name, err, status) => {
    expect(errorResponseBody(err, status)).toEqual({ error: 'Internal server error', success: false })
  })

  it('keeps the message of an error with a 4xx status that httpError did not make', () => {
    const err = Object.assign(new Error('request entity too large'), { status: 413 })
    expect(errorResponseBody(err, 413)).toEqual({ error: 'request entity too large', success: false })
  })

  it.each([
    ['TypeError', new TypeError("Cannot destructure property 'username' of 'req.body' as it is undefined.")],
    ['ReferenceError', new ReferenceError('handler is not defined')],
    ['RangeError', new RangeError('Invalid array length')],
  ])('hides the message of a %s behind a generic one', (_name, err) => {
    expect(errorResponseBody(err, 500)).toEqual({ error: 'Internal server error', success: false })
  })

  it('keeps the message of a programming error answered below 500', () => {
    const err = Object.assign(new TypeError('Invalid URL'), { status: 400 })
    expect(errorResponseBody(err, 400)).toEqual({ error: 'Invalid URL', success: false })
  })
})

const withFields = (message: string, fields: Record<string, unknown>) =>
  Object.assign(new Error(message), fields)
const refused = () =>
  withFields('connect ECONNREFUSED 10.0.3.7:5432', { code: 'ECONNREFUSED', syscall: 'connect' })

describe('routeErrorMessage', () => {
  it.each<[string, unknown]>([
    [
      'a database error',
      withFields('relation "x" does not exist', {
        code: '42P01',
        routine: 'parserOpenTable',
        severity: 'ERROR',
      }),
    ],
    ['a refused connection', refused()],
    [
      'a failed lookup',
      withFields('getaddrinfo ENOTFOUND db', { code: 'ENOTFOUND', syscall: 'getaddrinfo' }),
    ],
    ['a system error with only a syscall', withFields('read failed on 10.0.3.7', { syscall: 'read' })],
    ['an undici error', withFields('Connect Timeout Error (db:80)', { code: 'UND_ERR_CONNECT_TIMEOUT' })],
    ['a Node error', withFields('The "path" argument must be a string', { code: 'ERR_INVALID_ARG_TYPE' })],
    ['an unanswered Axios error', withFields('timeout of http://db', { isAxiosError: true })],
    ['a programming error', new TypeError("Cannot read properties of undefined (reading 'x')")],
    ['an AggregateError', new AggregateError([refused()], 'connect failed')],
    ['a failed fetch', new TypeError('fetch failed', { cause: refused() })],
    [
      'an error caused by a database error',
      new Error('Saving failed: relation "x"', { cause: pgError('x') }),
    ],
    ['a dropped database connection', new Error('Connection terminated unexpectedly')],
    ['an exhausted database pool', new Error('timeout exceeded when trying to connect')],
    [
      'an exhausted connection budget',
      new Error('timeout exceeded when trying to connect: all 30 user database connections are busy'),
    ],
    [
      'an error caused by a dropped database connection',
      new Error('Saving failed', { cause: new Error('Connection terminated') }),
    ],
    ['an error without a message', withFields('x', { message: '' })],
    ['a string', 'connect ECONNREFUSED 10.0.3.7:5432'],
    ['undefined', undefined],
  ])('hides the message of %s', (_name, error) => {
    expect(isClientFacingError(error)).toBe(false)
    expect(routeErrorMessage(error)).toBe('Internal server error')
    expect(routeErrorMessage(error, 'Disconnect failed')).toBe('Disconnect failed')
  })

  it.each([
    ['a plain Error', new Error('Oura is not connected')],
    ['an error worded like a database connection one', new Error('Connection to Garmin failed')],
    ['an httpError', httpError(503, 'Garmin push processing is not available')],
    ['an integration error', new NextcloudInputError('Connect Nextcloud first')],
    ["an error with a provider's own code", withFields('Grant refused', { code: 'invalid_grant' })],
    [
      'an answered Axios error',
      withFields('Request failed with status code 401', {
        code: 'ERR_BAD_REQUEST',
        isAxiosError: true,
        response: { status: 401 },
      }),
    ],
    ['an error caused by a client-facing one', new Error('No folder', { cause: new Error('404') })],
  ])('sends the message of %s', (_name, error) => {
    expect(isClientFacingError(error)).toBe(true)
    expect(routeErrorMessage(error, 'Disconnect failed')).toBe(error.message)
  })
})
