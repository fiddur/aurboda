import type { Context, SendActivityOptions } from '@fedify/fedify'

/**
 * Orders every delivery by its sender. Fedify appends the inbox origin to the key, so deliveries from one
 * actor to one server go one at a time, in the order they were queued. A per-object key would not order an
 * `Undo` after what it undoes, since the two have different ids. A delivery waiting for its retry is a new
 * job and does not hold up later ones.
 */
export const orderedFrom = (
  ctx: Pick<Context<void>, 'getActorUri'>,
  identifier: string,
): Pick<SendActivityOptions, 'orderingKey'> => ({ orderingKey: ctx.getActorUri(identifier).href })
