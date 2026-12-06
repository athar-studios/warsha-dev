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
