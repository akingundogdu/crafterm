import { Component } from '@geajs/core'
import './empty-page.css'
import { UITexts } from '@texts'
import { claudeButtonLabel, openOnEmptyPage } from './empty-page.store'

// Shown on a tab page with no panes (a new page, or a page whose last terminal
// closed): opens its first terminal or Claude terminal. Static per render, so the
// ids arrive through constructor fields — a manual `new X()` never populates
// `this.props`.
class EmptyPage extends Component {
  private readonly tabId: string
  private readonly pageId: string

  constructor(opts: { tabId: string; pageId: string }) {
    super()
    this.tabId = opts.tabId
    this.pageId = opts.pageId
  }

  template() {
    const T = UITexts.Pages.empty
    return (
      <div class="empty-page">
        <div class="empty-page-card">
          <div class="empty-page-title">{T.title}</div>
          <div class="empty-page-hint">{T.hint}</div>
          <div class="empty-page-actions">
            <button class="empty-page-button" onClick={() => openOnEmptyPage(this.tabId, this.pageId, false)}>
              {T.terminal}
            </button>
            <button class="empty-page-button" onClick={() => openOnEmptyPage(this.tabId, this.pageId, true)}>
              {claudeButtonLabel(this.tabId, this.pageId)}
            </button>
          </div>
        </div>
      </div>
    )
  }
}

export function buildEmptyPage(tabId: string, pageId: string): HTMLElement {
  const host = document.createElement('div')
  host.className = 'empty-page-host'
  new EmptyPage({ tabId, pageId }).render(host)
  return host
}
