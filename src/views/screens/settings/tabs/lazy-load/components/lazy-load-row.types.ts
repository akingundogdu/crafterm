export interface LazyLoadRowProps {
  label: string
  color: string | null
  checked: boolean
  disabled: boolean
  onToggle: (included: boolean) => void
}
