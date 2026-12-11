/** English copy for the session-history search tool. */
export const en = {
  'searchSessionHistory': {
    'toolSummary': 'Search indexed event text in one explicitly selected Workspace. Returns ranked, read-only excerpts with source event sequence IDs; it does not restore Sessions.',
    'workspaceHelp': 'Required Workspace ID from list_workspace. Search never spans outside this Workspace.',
    'queryHelp': 'Literal full-text query. Requires an enabled Session history search provider.',
    'archiveHelp': 'Search only archived Workspace members when true, otherwise only unarchived members. Defaults to false.',
    'limitHelp': 'Maximum matching Sessions to return, from 1 to {maximum}. Defaults to {default}.',
    'sequenceHelp': 'Sequence number of the matching source event.',
    'surfaceHelp': 'Whether the event is current, shadowed, or log-only.',
    'timeHelp': 'ISO 8601 source event time.',
    'excerptHelp': 'Bounded plain-text excerpt, at most {maximum} Unicode code points.',
    'callHeading': 'Search session history',
  },
}
