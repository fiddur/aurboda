import { NUTRIENT_FIELD_NAMES } from '@aurboda/api-spec'

import { trimStrings } from '../trim-input.ts'
import { retiredTool } from './retired-tools.ts'

export interface ToolCall {
  arguments?: unknown
  name?: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Applies `change` to every `tools/call` of a JSON-RPC body: one message or a batch. */
export const mapToolCalls = (body: unknown, change: (call: ToolCall) => ToolCall): unknown => {
  const mapMessage = (message: unknown): unknown => {
    if (!isRecord(message) || message.method !== 'tools/call' || !isRecord(message.params)) return message
    const params = change(message.params)
    return params === message.params ? message : { ...message, params }
  }
  return Array.isArray(body) ? body.map(mapMessage) : mapMessage(body)
}

export const trimToolCallArguments = (body: unknown): unknown =>
  mapToolCalls(body, (call) =>
    'arguments' in call ? { ...call, arguments: trimStrings(call.arguments) } : call,
  )

const nutrientNames: ReadonlySet<string> = new Set(NUTRIENT_FIELD_NAMES)

const foldNutrients = (args: Record<string, unknown>): Record<string, unknown> => {
  const { nutrients = {}, ...others } = args
  const old = Object.entries(others).filter(([name]) => nutrientNames.has(name))
  if (old.length === 0 || !isRecord(nutrients)) return args
  const rest = Object.entries(others).filter(([name]) => !nutrientNames.has(name))
  return { ...Object.fromEntries(rest), nutrients: { ...Object.fromEntries(old), ...nutrients } }
}

const FOOD_ITEM_TOOLS: ReadonlySet<unknown> = new Set(['add_food_item', 'update_food_item'])

const withNutrients = (call: ToolCall): ToolCall => {
  if (!FOOD_ITEM_TOOLS.has(call.name) || !isRecord(call.arguments)) return call
  const args = foldNutrients(call.arguments)
  return args === call.arguments ? call : { ...call, arguments: args }
}

const describingCurrentTools = (call: ToolCall): ToolCall => {
  if (call.name !== 'describe_tools' || !isRecord(call.arguments)) return call
  const { names } = call.arguments
  if (!Array.isArray(names) || !names.some(retiredTool)) return call
  const current = new Set(names.map((name: unknown) => retiredTool(name)?.tool ?? name))
  return { ...call, arguments: { ...call.arguments, names: [...current] } }
}

const withCurrentName = (call: ToolCall): ToolCall => {
  const retired = retiredTool(call.name)
  if (!retired) return call
  const old = call.arguments ?? {}
  return { ...call, arguments: isRecord(old) ? retired.toArguments(old) : old, name: retired.tool }
}

/**
 * A call as an assistant with an older tool list writes it, as the call it is now. The SDK drops arguments it does
 * not know without a word, so this has to come before it.
 */
export const currentToolCall = (call: ToolCall): ToolCall =>
  withNutrients(describingCurrentTools(withCurrentName(call)))
