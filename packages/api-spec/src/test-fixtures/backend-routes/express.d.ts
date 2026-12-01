// A stand-in for express's types, so the fixture needs no node_modules of its own.

export interface Request {
  params: Record<string, string>
}

export interface Response {
  json: (body: unknown) => void
}

export type Handler = (req: Request, res: Response) => void

type Matcher = (path: string, ...handlers: Handler[]) => Router

export interface Router {
  get: Matcher
  post: Matcher
  put: Matcher
  patch: Matcher
  delete: Matcher
  all: Matcher
  use: (...args: unknown[]) => Router
}

export interface Express extends Router {
  listen: (port: number) => void
}

export declare function Router(): Router

declare function express(): Express
export default express
