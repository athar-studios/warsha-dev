import { describe, it, expect } from 'vitest';

import { describeRpcError, isMissingProviderCredentials } from './rpcErrors';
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
