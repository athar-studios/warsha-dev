import React, { useState } from 'react';

/** Fixed-height, overscanned list: only viewport rows are mounted. */
export function VirtualList<T>({ items, rowHeight, height = 360, renderRow, itemKey }: {
  items: readonly T[];
  rowHeight: number;
  height?: number;
  renderRow: (item: T, index: number) => React.ReactNode;
  itemKey: (item: T) => React.Key;
}): JSX.Element {
  const [scrollTop, setScrollTop] = useState(0);
  const start = Math.max(0, Math.min(Math.floor(scrollTop / rowHeight) - 4, Math.max(0, items.length - 1)));
  const end = Math.min(items.length, start + Math.ceil(height / rowHeight) + 8);
  return <div style={{ height: Math.min(height, items.length * rowHeight), overflow: 'auto' }}
    onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)} data-testid="virtual-list">
    <div style={{ height: items.length * rowHeight, position: 'relative' }}>
      {items.slice(start, end).map((item, offset) => <div key={itemKey(item)}
        style={{ position: 'absolute', insetInline: 0, top: (start + offset) * rowHeight, height: rowHeight, overflow: 'hidden' }}>
        {renderRow(item, start + offset)}
      </div>)}
    </div>
  </div>;
}
