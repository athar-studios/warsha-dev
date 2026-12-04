import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import { VirtualList } from './VirtualList';

const items = Array.from({ length: 5000 }, (_, i) => ({ id: `row-${i}` }));

it('mounts only a window of 5000 rows and follows the scroll position', () => {
  render(
    <VirtualList
      items={items}
      rowHeight={32}
      height={280}
      itemKey={(item) => item.id}
      renderRow={(item) => <span>{item.id}</span>}
    />
  );
  const mounted = screen.getAllByText(/^row-/).length;
  expect(mounted).toBeGreaterThan(0);
  expect(mounted).toBeLessThan(40);
  expect(screen.queryByText('row-4999')).toBeNull();

  fireEvent.scroll(screen.getByTestId('virtual-list'), { target: { scrollTop: 32 * 4000 } });
  expect(screen.getByText('row-4000')).toBeTruthy();
  expect(screen.queryByText('row-0')).toBeNull();
  expect(screen.getAllByText(/^row-/).length).toBeLessThan(40);
});
