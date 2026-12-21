import type { WorkStatusAction } from '@views/types/types'

export interface WorkStatusRowProps {
  id: string
  title: string
  color: string
  action: WorkStatusAction | undefined
  onTitle: (raw: string) => string
  onColor: (color: string) => void
  onAction: (raw: string) => void
  onMove: (delta: -1 | 1) => void
  onDelete: () => void
}
