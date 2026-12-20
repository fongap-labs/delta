/** Return a value after checking the invariant expected by generated design tooling. */
export function requireValue<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a required design tooling value to be present.')
  }
  return value
}

/** The primitive token maps both the design-system audit and CLI graph seed from. */
export interface PrimitiveTokenSources {
  primitive: { tokens: Record<string, string>; colors: Record<string, string> }
}

/**
 * Primitive token entries shared by the design-system token graphs.
 * @param sources - loaded design sources.
 * @returns token-name/value pairs for the primitive and color token maps.
 */
export function primitiveTokenEntries(sources: PrimitiveTokenSources): Array<[string, string]> {
  return [...Object.entries(sources.primitive.tokens), ...Object.entries(sources.primitive.colors)]
}
