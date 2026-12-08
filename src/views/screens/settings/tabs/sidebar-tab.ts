import { UITexts } from '@texts'
import {
  makeOrientationChange,
  makeFontSizeChange,
  makeDetailToggle,
  makeRecencyToggle
} from './sidebar-tab.store'
import { buildOrientationSelect } from './components/orientation-select'
import { buildFontSizeInput } from './components/font-size-input'
import { buildDetailToggles } from './components/detail-toggles'
import { buildRecencyToggle } from './components/recency-toggle'
import { buildWorkStatusesEditor } from './work-statuses/work-statuses-editor'
import { buildLazyLoadSettings } from './lazy-load/lazy-load-settings'
import { buildSessionCommandSettings } from './session-command/session-command-settings'
import { buildStatuslineSettings } from './statusline/statusline-settings'

export function buildSidebarPanel(panel: HTMLElement): void {
  panel.insertAdjacentHTML('beforeend', `<h3>${UITexts.Settings.sidebar.heading}</h3>`)
  buildOrientationSelect({ panel, onChange: makeOrientationChange() })
  buildFontSizeInput({ panel, onChange: makeFontSizeChange() })
  buildDetailToggles({ panel, makeToggle: makeDetailToggle })
  buildRecencyToggle({ panel, makeToggle: makeRecencyToggle })
  panel.insertAdjacentHTML('beforeend', '<div></div>')
  buildWorkStatusesEditor(panel.lastElementChild as HTMLElement)
  panel.insertAdjacentHTML('beforeend', '<div></div>')
  buildLazyLoadSettings(panel.lastElementChild as HTMLElement)
  panel.insertAdjacentHTML('beforeend', '<div></div>')
  buildSessionCommandSettings(panel.lastElementChild as HTMLElement)
  panel.insertAdjacentHTML('beforeend', '<div></div>')
  buildStatuslineSettings(panel.lastElementChild as HTMLElement)
}
