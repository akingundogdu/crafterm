export interface WorkStatusRowProps {
  id: string
  title: string
  color: string
  onTitle: (raw: string) => string
  onColor: (color: string) => void
  onMove: (delta: -1 | 1) => void
  onDelete: () => void
}
