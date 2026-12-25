import { Component } from '@geajs/core'
import './tree-rows.css'
import { getTreeRuntime } from '../tree.registry'
import TreeRow from './tree-row'
import TreeSection from './tree-section'
import type { FlatItem } from '../tree.types'

const NO_ITEMS: FlatItem[] = []

// The row list. Reads the per-instance store (via the registry) and lays the
// flattened items out as a single top-level keyed `.map()` of `<TreeRow>` /
// `<TreeSection>` children. The controller re-mounts this view on every structural
// rebuild, so it reads fresh data at each mount (no cross-render reactivity). A view
// that was replaced renders no items: gea keeps every row of a keyed list registered
// until the row leaves the list, even after the list itself is disposed. The empty hint
// is an unconditional sibling of the map.
export default class TreeRows extends Component {
  declare props: { treeId: string; viewId: number }

  template({ treeId, viewId }: this['props']) {
    const { store, flat, getFilter } = getTreeRuntime(treeId)
    const items = store.viewId === viewId ? flat : NO_ITEMS
    return (
      <div class="crtree-rows" style={{ display: 'contents' }}>
        {items.map((it) =>
          it.kind === 'header' ? (
            <TreeSection key={it.id} treeId={treeId} id={it.section.id} />
          ) : (
            <TreeRow
              key={it.id}
              treeId={treeId}
              viewId={viewId}
              id={it.row.id}
              depth={it.depth}
              guides={it.guides}
              num={it.num}
            />
          )
        )}
        {items.length === 0 ? (
          <div class="crtree-empty">{getFilter() ? 'No matches' : 'Nothing here yet.'}</div>
        ) : null}
      </div>
    )
  }
}
