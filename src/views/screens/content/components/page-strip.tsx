import { Component } from '@geajs/core'
import './page-strip.css'
import { UITexts } from '@texts'
import store, { chipClass } from './page-strip.store'

// The strip between the status bar and the panes: the pages of the active tab and a
// "+" that adds an empty page. Hidden while no tab is on screen.
//
// The reactive markup lives in the CHILD component: the strip is mounted
// imperatively, and an imperatively-mounted gea component does not re-subscribe to
// store writes — only a JSX child does.
class PageStripBody extends Component {
  template() {
    const T = UITexts.Pages.strip
    const chips = store.chips
    return (
      <div class={'page-strip' + (store.tabId ? '' : ' page-strip-hidden')} aria-label={T.label}>
        {chips.map((chip) => (
          <button
            key={chip.id}
            class={chipClass(chip)}
            title={chip.isUnloaded ? T.unloaded : chip.badge === 'waiting' ? T.waiting : chip.title}
            draggable={true}
            onClick={() => store.open(chip.id)}
            onDblClick={() => store.rename(chip.id)}
            onContextMenu={(e: MouseEvent) => store.showMenu(e, chip.id)}
            onDragStart={(e: DragEvent) => {
              if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
              store.dragStart(chip.id)
            }}
            onDragOver={(e: DragEvent) => e.preventDefault()}
            onDrop={(e: DragEvent) => {
              e.preventDefault()
              store.dropOn(chip.id)
            }}
            onDragEnd={() => store.dragEnd()}
          >
            <span class="page-strip-dot" />
            <span class="page-strip-title">{chip.title}</span>
          </button>
        ))}
        <button class="page-strip-add" title={T.addTitle} aria-label={T.addTitle} onClick={() => store.add()}>
          {T.add}
        </button>
      </div>
    )
  }
}

export default class PageStrip extends Component {
  template() {
    return (
      <div class="page-strip-root">
        <PageStripBody />
      </div>
    )
  }
}

// Mount the strip into the content column, right above the content area.
export function mountPageStrip(contentCol: HTMLElement, contentEl: HTMLElement): void {
  const host = document.createElement('div')
  host.className = 'page-strip-host'
  contentCol.insertBefore(host, contentEl)
  new PageStrip().render(host)
}
