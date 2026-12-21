import { describe, it, expect } from 'vitest';

import {
  SPECIFIC_PROVIDER_ERROR_KEYS,
  describeRpcError,
  getProviderErrorKind,
  isMissingProviderCredentials,
  isSpecificProviderErrorKey,
} from './rpcErrors';
const t = (key: string): string => key;
describe('first run prerequisites', () => {
  it.each([{ data: { kind: 'git_missing' } }, new Error('cannot initialize repository')])(
    'explains Git without raw RPC detail',
    (error) => {
      expect(describeRpcError(error, t)).toEqual({ key: 'home.errors.git_missing', detail: '' });
    }
  );
  it.each([
    { data: { kind: 'provider_no_credentials' } },
    new Error('No active credentials for provider: open_router'),
    'Model not found: No active credentials',
  ])('recognizes missing credentials', (error) => {
    expect(isMissingProviderCredentials(error)).toBe(true);
    expect(describeRpcError(error, t).key).toBe('home.errors.provider_no_credentials');
  });
});

describe('GitHub source errors (R-2, R-5, N-3)', () => {
  it.each([
    [
      'GitHub repository https://github.com/a/b was created but could not be cloned: git clone failed: x',
      'home.errors.repo_created_not_cloned',
    ],
    [
      'repository name may only contain English letters, digits, `.`, `_` and `-`',
      'home.errors.repo_name_invalid',
    ],
    ['repository name `repo.git` is not allowed', 'home.errors.repo_name_invalid'],
    ['repository name must not be empty', 'home.errors.repo_name_empty'],
    [
      'folder `/home/me` is too broad to be a project (home folder or filesystem root)',
      'home.errors.folder_too_broad',
    ],
  ])('maps %s', (message, key) => {
    expect(describeRpcError(new Error(message), t).key).toBe(key);
  });
});

describe('provider failures are plain language (HO-2)', () => {
  const t = (key: string): string => key;
  it.each([
    'RPC error -32000: provider error: upstream returned 503 Service Unavailable',
    'RPC error -32000: provider error: anthropic overloaded_error',
    'provider error: bad gateway',
  ])('maps %s to the provider_unavailable key with no raw detail', (message) => {
    expect(describeRpcError(new Error(message), t)).toEqual({
      key: 'home.errors.provider_unavailable',
      detail: '',
    });
  });

  it('keeps the missing-credentials guidance for a provider with no key', () => {
    expect(
      describeRpcError(new Error('RPC error -32000: no active credentials for provider x'), t).key
    ).toBe('home.errors.provider_no_credentials');
  });

  it.each([
    [
      'RPC error -32000: provider error: Model not found: claude-nonexistent-999',
      'home.errors.model_not_found',
    ],
    [
      'RPC error -32000: provider error: Authentication failed: invalid x-api-key',
      'home.errors.provider_auth',
    ],
    [
      'RPC error -32000: provider error: HTTP 403 forbidden for organization',
      'home.errors.provider_auth',
    ],
    [
      'RPC error -32000: provider error: Rate limited: 429 Too Many Requests',
      'home.errors.provider_rate_limited',
    ],
    [
      'RPC error -32000: provider error: Quota exhausted: insufficient_quota',
      'home.errors.provider_quota_exhausted',
    ],
    [
      'RPC error -32000: provider error: Timeout: request timed out after 30s',
      'home.errors.provider_timeout',
    ],
    [
      'RPC error -32000: provider error: Budget exceeded',
      'home.errors.provider_budget_exceeded',
    ],
  ])('maps specific provider failure %s honestly to %s instead of provider_unavailable', (message, expectedKey) => {
    const described = describeRpcError(new Error(message), t);
    expect(described.key).toBe(expectedKey);
    expect(described.key).not.toBe('home.errors.provider_unavailable');
    expect(described.detail).toBe('');
  });
});

describe('structured provider error kinds (R-RES-5 & R-RES-6)', () => {
  it('getProviderErrorKind extracts only provider_* kinds', () => {
    expect(getProviderErrorKind({ data: { kind: 'provider_rate_limited' } })).toBe(
      'provider_rate_limited'
    );
    expect(getProviderErrorKind({ data: { kind: 'provider_no_credentials' } })).toBe(
      'provider_no_credentials'
    );
    expect(getProviderErrorKind({ data: { kind: 'git_missing' } })).toBeUndefined();
    expect(getProviderErrorKind({ data: { kind: 42 } })).toBeUndefined();
    expect(getProviderErrorKind(new Error('provider_auth'))).toBeUndefined();
    expect(getProviderErrorKind(null)).toBeUndefined();
  });

  it('isSpecificProviderErrorKey accepts all provider keys and rejects non-provider keys', () => {
    for (const key of SPECIFIC_PROVIDER_ERROR_KEYS) {
      expect(isSpecificProviderErrorKey(key)).toBe(true);
    }
    expect(isSpecificProviderErrorKey('home.errors.server_error')).toBe(false);
    expect(isSpecificProviderErrorKey('home.errors.git_missing')).toBe(false);
    expect(isSpecificProviderErrorKey('secretary.error')).toBe(false);
  });

  it.each([
    ['provider_model_not_found', 'home.errors.model_not_found'],
    ['provider_auth', 'home.errors.provider_auth'],
    ['provider_rate_limited', 'home.errors.provider_rate_limited'],
    ['provider_quota_exhausted', 'home.errors.provider_quota_exhausted'],
    ['provider_timeout', 'home.errors.provider_timeout'],
    ['provider_budget_exceeded', 'home.errors.provider_budget_exceeded'],
    ['provider_unavailable', 'home.errors.provider_unavailable'],
    ['provider_no_credentials', 'home.errors.provider_no_credentials'],
  ] as const)(
    'describeRpcError maps structured data.kind %s to %s with empty detail',
    (kind, expectedKey) => {
      const described = describeRpcError({ data: { kind }, message: 'opaque daemon detail' }, t);
      expect(described).toEqual({ key: expectedKey, detail: '' });
    }
  );

  it('prefers structured data.kind over conflicting message substring fallback', () => {
    const err = Object.assign(new Error('RPC error -32000: Model not found: gpt-4o'), {
      data: { kind: 'provider_rate_limited' },
    });
    expect(describeRpcError(err, t)).toEqual({
      key: 'home.errors.provider_rate_limited',
      detail: '',
    });

    const dailyLimitErr = Object.assign(
      new Error('daily limit reached: spent 100 cents of 100 cents cap'),
      {
        data: { kind: 'secretary_daily_limit_reached', spent_cents: 100, cap_cents: 100 },
      }
    );
    expect(describeRpcError(dailyLimitErr, t)).toEqual({
      key: 'home.errors.secretary_daily_limit_reached',
      detail: '',
    });
  });

  it('falls back to substring classification when data.kind is an unknown provider_* kind', () => {
    const err = {
      data: { kind: 'provider_future_variant' },
      message: 'RPC error -32000: provider error: Authentication failed: bad key',
    };
    expect(describeRpcError(err, t)).toEqual({
      key: 'home.errors.provider_auth',
      detail: '',
    });
  });
});
