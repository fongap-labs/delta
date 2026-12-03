/** One repository-relative generated persistence artifact. */
export interface PersistenceArtifact {
  readonly path: string
  readonly content: string
}

/** Wrap one canonical Chinese document as a generated artifact. */
export function renderPersistenceDocument(path: string, content: string): PersistenceArtifact {
  return { path, content }
}
