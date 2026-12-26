import { describe, expect, it } from 'vitest'

import { errorResponseBody, httpError, isHttpError } from './http-error.ts'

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
