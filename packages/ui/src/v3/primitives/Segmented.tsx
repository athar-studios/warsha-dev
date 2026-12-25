// packages/ui/src/v3/primitives/Segmented.tsx — Design System v3 Segmented Control (DS v3 §3.1)
// 2–4 options, single choice, role="radiogroup", arrows move, Space/Enter selects.
// CLEAN-16: a press selects on primary-button pointerdown AND on click (see ./radioActivation), once per gesture.
// No inline pointer-events: the CLEAN-10 container `none` / button `auto` inversion was removed — label content
// resolves the click to the button by ordinary bubbling.

import React, { useRef } from 'react';

import { radioActivation } from './radioActivation';

export interface SegmentedOption {
  value: string;
  label: React.ReactNode;
  disabled?: boolean;
}

export interface SegmentedProps {
  options: SegmentedOption[];
  value: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
  'data-action'?: string;
  'data-testid'?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

export const Segmented: React.FC<SegmentedProps> = ({
  options,
  value,
  onChange = () => {},
  disabled = false,
  className = '',
  style,
  'data-action': dataAction,
  'data-testid': dataTestId,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  const handleKeyDown = (e: React.KeyboardEvent, currentIndex: number) => {
    if (options.length === 0) return;
    const isRtl = containerRef.current
      ? window.getComputedStyle(containerRef.current).direction === 'rtl'
      : false;
    let step = 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      step = e.key === 'ArrowRight' && isRtl ? -1 : 1;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      step = e.key === 'ArrowLeft' && isRtl ? 1 : -1;
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (!options[currentIndex].disabled && !disabled) {
        onChange(options[currentIndex].value);
      }
      return;
    }

    if (step !== 0 && !disabled) {
      let nextIndex = currentIndex;
      for (let i = 1; i < options.length; i += 1) {
        const candidate = (currentIndex + step * i + options.length) % options.length;
        if (!options[candidate].disabled) {
          nextIndex = candidate;
          break;
        }
      }
      if (nextIndex !== currentIndex) {
        const nextOpt = options[nextIndex];
        onChange(nextOpt.value);
        const buttons = containerRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
        buttons?.[nextIndex]?.focus();
      }
    }
  };

  return (
    <div
      ref={containerRef}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={`w-segmented ${className}`.trim()}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        backgroundColor: 'var(--w-sunken)',
        borderRadius: 'var(--w-radius-sm)',
        padding: 'var(--w-space-1)',
        gap: 'var(--w-space-1)',
        fontFamily: 'var(--w-font-sans)',
        ...style,
      }}
      data-action={dataAction}
      data-testid={dataTestId}
    >
      {options.map((opt, idx) => {
        const isSelected = opt.value === value;
        const optDisabled = disabled || opt.disabled;
        const activation = radioActivation<HTMLButtonElement>(() => onChange(opt.value), {
          disabled: optDisabled,
          onKeyDown: (e) => handleKeyDown(e, idx),
        });

        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={isSelected}
            disabled={optDisabled}
            tabIndex={isSelected ? 0 : -1}
            {...activation}
            className={`w-segmented__item ${isSelected ? 'w-segmented__item--selected' : ''}`.trim()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 'none',
              borderRadius: 'var(--w-radius-sm)',
              paddingBlock: 'var(--w-space-1)',
              paddingInline: 'var(--w-space-3)',
              minHeight: 'var(--w-control-height)',
              fontSize: 'var(--w-font-size-sm)',
              lineHeight: 'var(--w-line-height-sm)',
              fontWeight: isSelected ? 'var(--w-font-weight-medium)' : 'var(--w-font-weight-regular)',
              backgroundColor: isSelected ? 'var(--w-surface)' : 'transparent',
              color: isSelected ? 'var(--w-text)' : 'var(--w-text-muted)',
              boxShadow: isSelected ? 'var(--w-shadow-1)' : 'none',
              cursor: optDisabled ? 'not-allowed' : 'pointer',
              opacity: optDisabled ? 0.5 : 1,
              transition: 'background-color var(--w-dur-fast) var(--w-ease), color var(--w-dur-fast) var(--w-ease)',
            }}
            data-action={dataAction ? `${dataAction}.${opt.value}` : undefined}
          >
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
};

Segmented.displayName = 'Segmented';
