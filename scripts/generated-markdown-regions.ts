/** Parse and update generated regions in Markdown documents. */

/** Complete opening marker line with its generated-region slug. */
const GENERATED_REGION_BEGIN_LINE = /^<!-- BEGIN GENERATED (\S+)(?: [^>]*)? -->$/
/** Complete closing marker line with its generated-region slug. */
const GENERATED_REGION_END_LINE = /^<!-- END GENERATED (\S+) -->$/
/** Detect malformed generated-region marker lines. */
const GENERATED_REGION_MARKER_HINT = /^<!-- (?:BEGIN|END) GENERATED /

/** One generated region and its line boundaries. */
export interface GeneratedRegion {
  slug: string
  begin: number
  end: number
  text: string
}

/** Locate generated regions and reject malformed, nested, or unmatched markers. */
export function generatedRegions(content: string): GeneratedRegion[] {
  const lines = content.split('\n')
  const regions: GeneratedRegion[] = []
  let open: { slug: string; begin: number } | null = null
  for (const [index, line] of lines.entries()) {
    const begin = GENERATED_REGION_BEGIN_LINE.exec(line)
    if (begin?.[1]) {
      if (open) throw new Error('generated region BEGIN marker nested inside an open region')
      open = { slug: begin[1], begin: index }
      continue
    }
    const end = GENERATED_REGION_END_LINE.exec(line)
    if (end?.[1]) {
      if (!open) throw new Error('generated region END marker without a BEGIN')
      if (end[1] !== open.slug) throw new Error(`generated region END slug '${end[1]}' does not match its BEGIN slug '${open.slug}'`)
      regions.push({ ...open, end: index, text: lines.slice(open.begin, index + 1).join('\n') })
      open = null
      continue
    }
    if (GENERATED_REGION_MARKER_HINT.test(line)) {
      throw new Error(`malformed generated region marker line: ${JSON.stringify(line)}`)
    }
  }
  if (open) throw new Error('generated region BEGIN marker without an END')
  return regions
}

/** Wrap Markdown content in a generated-region boundary. */
export function renderGeneratedRegion(slug: string, body: string): string {
  return [`<!-- BEGIN GENERATED ${slug} -->`, body, `<!-- END GENERATED ${slug} -->`].join('\n')
}

/** Replace one existing generated region with the same slug. */
export function spliceGeneratedRegion(content: string, region: string): string {
  const slug = generatedRegions(region)[0]?.slug
  const matches = generatedRegions(content).filter(candidate => candidate.slug === slug)
  const match = matches[0]
  if (slug === undefined || matches.length !== 1 || match === undefined) {
    throw new Error(`expected exactly 1 generated region '${slug ?? '?'}', found ${matches.length}; add its BEGIN/END markers once`)
  }
  const lines = content.split('\n')
  return [...lines.slice(0, match.begin), region, ...lines.slice(match.end + 1)].join('\n')
}
