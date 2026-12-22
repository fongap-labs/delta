/** Output schema helpers shared by the Delta memory tool families. */
import type { ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'

/**
 * Output envelope shared by the memory and knowledge query tools.
 * @param properties - per-entry field schemas.
 * @returns one object schema holding a status and an entries array.
 */
export function entriesEnvelope<const P extends ParameterSchemaSpec>(properties: P) {
  return {
    type: 'object' as const,
    additionalProperties: false as const,
    properties: {
      status: { type: 'string' as const, enum: ['success', 'denied', 'cancelled', 'unavailable'] as const, required: true as const },
      entries: {
        type: 'array' as const,
        items: { type: 'object' as const, additionalProperties: false as const, properties },
      },
    },
  }
}
