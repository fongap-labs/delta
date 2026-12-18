import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'

/** Host-supplied mark presentation plus the assembled logo URL. */
export interface OfficialBrandMarkProps extends SidebarBrandMarkOwnerProps {
  /** Assembled URL of Delta's mark, imported by the assembly entry. */
  logo: string
}

/**
 * Render Delta's own mark with the presentation requested by its host surface.
 * @param props - Host-supplied mark presentation and assembled logo URL.
 * @returns the Delta mark.
 */
export function OfficialBrandMark({ size, logo }: OfficialBrandMarkProps) {
  return <img src={logo} alt="" width={size} height={size} draggable={false} />
}

/**
 * Render the Delta product name beside its independently slotted mark.
 * @returns the official name wordmark.
 */
export function OfficialBrandName() {
  return 'Delta'
}
