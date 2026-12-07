/** Return a value after checking the invariant expected by generated design tooling. */
export function requireValue<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a required design tooling value to be present.')
  }
  return value
}
