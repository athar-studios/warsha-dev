// Tests for the one-button web deploy (PLAN.md M5a): render, the four statuses
// and the deploy callback.
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '@warsha/i18n/v3';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { WebDeployButton } from './WebDeployButton';

function renderIn(locale: 'ar' | 'en', node: ReactElement) {
  return render(<I18nProvider initialLocale={locale}>{node}</I18nProvider>);
}

describe('WebDeployButton', () => {
  it('deploys on click when idle', () => {
    const onDeploy = vi.fn();
    renderIn('en', <WebDeployButton disabled={false} status="idle" onDeploy={onDeploy} />);

    const button = screen.getByTestId('web-deploy-button');
    expect(button).toHaveAttribute('data-status', 'idle');
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent('Deploy to web');
    expect(screen.getByTestId('web-deploy-status')).toHaveTextContent(
      'Ready to deploy the built web artifact to the configured target'
    );

    fireEvent.click(button);
    expect(onDeploy).toHaveBeenCalledTimes(1);
  });

  it('says it is busy and swallows clicks while deploying', () => {
    const onDeploy = vi.fn();
    renderIn('en', <WebDeployButton disabled={false} status="deploying" onDeploy={onDeploy} />);

    const button = screen.getByTestId('web-deploy-button');
    expect(button).toHaveAttribute('data-status', 'deploying');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveTextContent('Deploying…');
    // §8: the bench has no spinner of its own — the working lamp is the busy reading, and `tokens.css`
    // stops its breathe for an owner who asked for no motion.
    expect(
      screen.getByTestId('web-deploy-status').querySelector('[data-warsha-lamp="working"]')
    ).toBeInTheDocument();

    fireEvent.click(button);
    expect(onDeploy).not.toHaveBeenCalled();
  });

  it('marks a finished deploy and a failed one with a lamp and a word', () => {
    const onDeploy = vi.fn();
    const { rerender } = renderIn(
      'en',
      <WebDeployButton disabled={false} status="done" onDeploy={onDeploy} />
    );

    const done = screen.getByTestId('web-deploy-button');
    expect(done).toHaveAttribute('data-status', 'done');
    expect(done).toHaveTextContent('Deployed');
    expect(screen.getByTestId('web-deploy-status')).toHaveTextContent('Deployed.');
    expect(
      screen.getByTestId('web-deploy-status').querySelector('[data-warsha-lamp="ok"]')
    ).toBeInTheDocument();
    // A finished deploy is still clickable: the owner may deploy again.
    expect(done).toBeEnabled();
    fireEvent.click(done);
    expect(onDeploy).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="en">
        <WebDeployButton disabled={false} status="error" onDeploy={onDeploy} />
      </I18nProvider>
    );

    const failed = screen.getByTestId('web-deploy-button');
    expect(failed).toHaveAttribute('data-status', 'error');
    expect(failed).toHaveTextContent('Deploy failed');
    expect(screen.getByTestId('web-deploy-status')).toBeInTheDocument();
    expect(
      screen.getByTestId('web-deploy-status').querySelector('[data-warsha-lamp="fail"]')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('web-deploy-spinner')).not.toBeInTheDocument();
  });

  it('stays off while the caller says it is blocked', () => {
    const onDeploy = vi.fn();
    renderIn('en', <WebDeployButton disabled status="idle" onDeploy={onDeploy} />);

    const button = screen.getByTestId('web-deploy-button');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute(
      'title',
      'Deploy stays off until the release preflight is green'
    );
    expect(button).toHaveStyle({ opacity: '0.6' });

    fireEvent.click(button);
    expect(onDeploy).not.toHaveBeenCalled();
  });

  it('follows the locale for every status', () => {
    const { rerender } = renderIn(
      'ar',
      <WebDeployButton disabled={false} status="idle" onDeploy={() => undefined} />
    );

    expect(screen.getByTestId('web-deploy-button')).toHaveTextContent('نشر إلى الويب');

    rerender(
      <I18nProvider initialLocale="ar">
        <WebDeployButton disabled={false} status="deploying" onDeploy={() => undefined} />
      </I18nProvider>
    );
    expect(screen.getByTestId('web-deploy-button')).toHaveTextContent('جاري النشر…');

    rerender(
      <I18nProvider initialLocale="ar">
        <WebDeployButton disabled={false} status="done" onDeploy={() => undefined} />
      </I18nProvider>
    );
    expect(screen.getByTestId('web-deploy-button')).toHaveTextContent('تم النشر');

    rerender(
      <I18nProvider initialLocale="ar">
        <WebDeployButton disabled={false} status="error" onDeploy={() => undefined} />
      </I18nProvider>
    );
    expect(screen.getByTestId('web-deploy-button')).toHaveTextContent('فشل النشر');
    expect(screen.getByTestId('web-deploy-status')).toHaveTextContent(
      'فشل النشر. تحقّق من بيانات الاعتماد والهدف'
    );
  });
});
