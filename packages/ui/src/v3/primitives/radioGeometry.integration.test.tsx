// CLEAN-17 integration: real Segmented + radioActivation + geometric fallback — one onChange per gesture.
import { fireEvent, render, screen } from '@testing-library/react';
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Segmented } from './Segmented';
import {
  __setRadioGeometryAllowUntrustedForTests,
  useRadioGeometryFallback,
} from './radioGeometry';

const OPTIONS = [
  { value: 'one', label: 'One' },
  { value: 'two', label: 'Two' },
  { value: 'three', label: 'Three' },
];
const originalRect = Element.prototype.getBoundingClientRect;
const originalEfp = document.elementsFromPoint;

function App({ onChange }: { onChange: (v: string) => void }): React.ReactElement {
  useRadioGeometryFallback();
  const [value, setValue] = useState('one');
  return (
    <div>
      <Segmented
        options={OPTIONS}
        value={value}
        onChange={(v) => {
          onChange(v);
          setValue(v);
        }}
      />
      <div data-testid="overlay" />
    </div>
  );
}

function radio(name: string): HTMLElement {
  return screen.getByRole('radio', { name });
}

describe('Segmented + radioActivation + geometric fallback (CLEAN-17)', () => {
  beforeEach(() => {
    __setRadioGeometryAllowUntrustedForTests(true);
  });
  afterEach(() => {
    __setRadioGeometryAllowUntrustedForTests(false);
    Element.prototype.getBoundingClientRect = originalRect;
    if (originalEfp) document.elementsFromPoint = originalEfp;
    else Reflect.deleteProperty(document, 'elementsFromPoint');
  });

  it('a normal real-order click (pointerdown, pointerup, click) fires onChange once', () => {
    const onChange = vi.fn();
    render(<App onChange={onChange} />);
    const two = radio('Two');
    fireEvent.pointerDown(two, { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(two, { button: 0 });
    fireEvent.click(two, { detail: 1 });
    expect(onChange.mock.calls).toEqual([['two']]);
    expect(two).toHaveAttribute('aria-checked', 'true');
  });

  it('an overlay-covered click fires onChange once, even when the real click lands on the overlay or the radio', () => {
    const onChange = vi.fn();
    render(<App onChange={onChange} />);
    const overlay = screen.getByTestId('overlay');
    const three = radio('Three');
    Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
      return this === three ? new DOMRect(10, 10, 80, 30) : new DOMRect(0, 0, 0, 0);
    };
    document.elementsFromPoint = () => [overlay, three];

    fireEvent.pointerDown(overlay, { button: 0, clientX: 50, clientY: 25 });
    fireEvent.pointerUp(overlay, { button: 0 });
    fireEvent.click(overlay, { detail: 1 });
    fireEvent.click(three, { detail: 1 });
    expect(onChange.mock.calls).toEqual([['three']]);
    expect(three).toHaveAttribute('aria-checked', 'true');
  });

  it('keyboard Enter, Space and arrows still work, one onChange each', () => {
    const onChange = vi.fn();
    render(<App onChange={onChange} />);
    const one = radio('One');
    one.focus();

    fireEvent.keyDown(one, { key: 'ArrowRight' });
    expect(onChange.mock.calls).toEqual([['two']]);

    const two = radio('Two');
    fireEvent.keyDown(two, { key: 'Enter' });
    fireEvent.keyDown(two, { key: ' ' });
    expect(onChange.mock.calls).toEqual([['two'], ['two'], ['two']]);

    fireEvent.keyDown(two, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('one');
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it('a keyboard-synthesised click right after a click-less pointerdown is still honoured', () => {
    const onChange = vi.fn();
    render(<App onChange={onChange} />);
    const two = radio('Two');
    fireEvent.pointerDown(two, { button: 0 });
    fireEvent.keyDown(two, { key: 'Enter' });
    fireEvent.click(two, { detail: 0 });
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('forwards aria-labelledby, reverses horizontal arrows in RTL, and skips disabled options', () => {
    const onChange = vi.fn();
    const options = [
      { value: 'one', label: 'One' },
      { value: 'two', label: 'Two', disabled: true },
      { value: 'three', label: 'Three' },
    ];
    render(
      <div dir="rtl" style={{ direction: 'rtl' }}>
        <span id="seg-label">Source</span>
        <Segmented
          options={options}
          value="one"
          onChange={onChange}
          aria-labelledby="seg-label"
        />
      </div>
    );

    const group = screen.getByRole('radiogroup', { name: 'Source' });
    expect(group).toBeInTheDocument();

    const one = radio('One');
    one.focus();

    // In RTL, ArrowLeft advances forward and skips disabled 'two' -> 'three'.
    fireEvent.keyDown(one, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('three');

    // In RTL, ArrowRight moves backward and wraps past disabled 'two' -> 'three'.
    fireEvent.keyDown(one, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('three');
    expect(radio('Three')).toHaveFocus();
  });
});
