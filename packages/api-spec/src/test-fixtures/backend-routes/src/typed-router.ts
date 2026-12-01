import { type Handler, Router } from 'express'

type StrictMatcher<T> = <ResBody = never>(path: string, ...handlers: Array<Handler & { body?: ResBody }>) => T

export type TypedRouter = Router & {
  get: StrictMatcher<TypedRouter>
  post: StrictMatcher<TypedRouter>
}

export const typedRouter = (): TypedRouter => Router() as TypedRouter
