/**
 * Localized mapping for raw daemon RPC errors on the Simple Home composer
 * (R-4). The decision carries a catalog key, never copy: the banner renders
 * `t(key)` so Arabic stays Arabic (same key+detail shape as the U-2 startup
 * errors), with the raw daemon message isolated in a `dir="auto"` detail span
 * for technical debugging.
 */

/** Translator shape shared with the copy helpers (`packages/i18n` `useT`). */
export type Translate = (key: string, vars?: Record<string, string | number>) => string;

export type RpcErrorKey =
  | 'home.errors.git_missing'
  | 'home.errors.not_git_repo'
  | 'home.errors.clone_failed'
  | 'home.errors.github_not_configured'
  | 'home.errors.repo_name_taken'
  | 'home.errors.folder_exists_not_empty'
  | 'home.errors.folder_missing'
  | 'home.errors.repo_name_empty'
  | 'home.errors.repo_name_invalid'
  | 'home.errors.repo_created_not_cloned'
  | 'home.errors.folder_too_broad'
  | 'home.errors.model_not_found'
  | 'home.errors.provider_auth'
  | 'home.errors.provider_rate_limited'
  | 'home.errors.provider_quota_exhausted'
  | 'home.errors.provider_timeout'
  | 'home.errors.provider_budget_exceeded'
  | 'home.errors.provider_unavailable'
  | 'home.errors.provider_no_credentials'
  | 'home.errors.secretary_daily_limit_reached'
  | 'home.errors.server_error'
  | 'home.errors.action_failed';

/**
 * What an error banner renders for a daemon rejection: a catalog key through
 * `t`, plus the raw detail. Already-localized validation copy keeps flowing
 * as a plain string beside this shape (see the home composer error state).
 */
export interface DescribedRpcError {
  key: string;
  detail: string;
}

const SUBSTRING_RULES: ReadonlyArray<{ needle: string; key: RpcErrorKey }> = [
  // R-2: the remote exists but the local copy failed. This message also carries
  // the clone failure text, so it must match before `git clone failed`.
  { needle: 'was created but could not be cloned', key: 'home.errors.repo_created_not_cloned' },
  // N-3: the daemon refuses a home folder or filesystem root as a project.
  { needle: 'is too broad to be a project', key: 'home.errors.folder_too_broad' },
  { needle: 'not a git repository', key: 'home.errors.not_git_repo' },
  { needle: 'git clone failed', key: 'home.errors.clone_failed' },
  { needle: 'github token is not configured', key: 'home.errors.github_not_configured' },
  { needle: 'name already exists', key: 'home.errors.repo_name_taken' },
  // The daemon reports both "`{}` already exists and is not empty" (clone
  // target) and bare "already exists" variants; both mean the same to the
  // owner, so the bare needle trails the specific one.
  { needle: 'already exists and is not empty', key: 'home.errors.folder_exists_not_empty' },
  { needle: 'already exists', key: 'home.errors.folder_exists_not_empty' },
  { needle: 'does not exist or is not a directory', key: 'home.errors.folder_missing' },
  { needle: 'is not a directory', key: 'home.errors.folder_missing' },
  { needle: 'repository name must not be empty', key: 'home.errors.repo_name_empty' },
  { needle: 'repository name', key: 'home.errors.repo_name_invalid' },
];

/** The message of a thrown value, or an empty string when it carries none. */
function detailOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string')
    return err.message;
  const message = String(err);
  return message.length > 0 ? message : '';
}

/**
 * Describe a daemon RPC rejection as a localized catalog key plus the raw
 * detail. Matching is on a lowercased substring of the message, in table
 * order above; unknown messages fall back to `home.errors.server_error` with
 * the raw message kept as detail. `t` is accepted (matching the copy-helper
 * convention) but translation happens at render time, so the key stays
 * serializable.
 */
export function describeRpcError(err: unknown, _t: Translate): DescribedRpcError {
  const detail = detailOf(err);
  const lowered = detail.toLowerCase();
  const kind = rpcErrorKind(err);
  if (kind === 'git_missing' || lowered.includes('cannot initialize repository')) {
    return { key: 'home.errors.git_missing', detail: '' };
  }
  // secretary.chat DailyLimitReached is the daemon's own daily cap, not a
  // provider budget: keep it out of the provider_* kinds and their copy.
  if (kind === 'secretary_daily_limit_reached') {
    return { key: 'home.errors.secretary_daily_limit_reached', detail: '' };
  }
  // RAA-1: classify specific provider failures (404 bad model, 401/403 auth, 429 rate limit,
  // 402 quota, timeout, budget) BEFORE the generic "provider error" unavailable fallback.
  // R-RES-5: prefer structured error kind when available
  const providerKind = getProviderErrorKind(err);
  if (providerKind) {
    const keyMap: Record<string, RpcErrorKey> = {
      provider_model_not_found: 'home.errors.model_not_found',
      provider_auth: 'home.errors.provider_auth',
      provider_rate_limited: 'home.errors.provider_rate_limited',
      provider_quota_exhausted: 'home.errors.provider_quota_exhausted',
      provider_timeout: 'home.errors.provider_timeout',
      provider_budget_exceeded: 'home.errors.provider_budget_exceeded',
      provider_unavailable: 'home.errors.provider_unavailable',
      provider_no_credentials: 'home.errors.provider_no_credentials',
    };
    const mappedKey = keyMap[providerKind];
    if (mappedKey) {
      return { key: mappedKey, detail: '' };
    }
  }
  const specificProviderKey = classifySpecificProviderError(lowered);
  if (specificProviderKey) {
    return { key: specificProviderKey, detail: '' };
  }
  // HO-2: a model provider that is down, overloaded or rejecting (e.g. HTTP 503) surfaces from the
  // daemon as "RPC error -32000: provider error: ...". That is plumbing, not something the owner
  // can act on: show one plain sentence and keep the raw text out of every banner and toast.
  if (isProviderFailure(lowered)) {
    return { key: 'home.errors.provider_unavailable', detail: '' };
  }
  if (isMissingProviderCredentials(err)) {
    return { key: 'home.errors.provider_no_credentials', detail: '' };
  }
  for (const rule of SUBSTRING_RULES) {
    if (lowered.includes(rule.needle)) {
      return { key: rule.key, detail };
    }
  }
  return { key: 'home.errors.server_error', detail };
}

/** The backend error discriminator; older clients/daemons may not carry data. */
export function rpcErrorKind(err: unknown): string | undefined {
  if (!err || typeof err !== 'object' || !('data' in err)) return undefined;
  const data = err.data;
  return data && typeof data === 'object' && 'kind' in data && typeof data.kind === 'string'
    ? data.kind
    : undefined;
}

/**
 * R-RES-5: structured error kind for provider errors.
 * The daemon's `ProviderError` variants have a `kind` field (`provider_model_not_found`,
 * `provider_auth`, `provider_rate_limited`, `provider_quota_exhausted`, `provider_timeout`,
 * `provider_budget_exceeded`, `provider_unavailable`, `provider_no_credentials`).
 * This extracts it when present.
 */
export function getProviderErrorKind(err: unknown): string | undefined {
  const kind = rpcErrorKind(err);
  if (kind && kind.startsWith('provider_')) {
    return kind;
  }
  return undefined;
}

/** R-RES-6: all specific provider error keys used for inline checks. */
export const SPECIFIC_PROVIDER_ERROR_KEYS = [
  'home.errors.model_not_found',
  'home.errors.provider_auth',
  'home.errors.provider_rate_limited',
  'home.errors.provider_quota_exhausted',
  'home.errors.provider_timeout',
  'home.errors.provider_budget_exceeded',
  'home.errors.provider_unavailable',
  'home.errors.provider_no_credentials',
] as const;

/**
 * R-RES-6: check if an error key is one of the specific provider error keys.
 * Used to determine whether to show the detailed message or a generic error.
 */
export function isSpecificProviderErrorKey(key: string): key is RpcErrorKey {
  return (SPECIFIC_PROVIDER_ERROR_KEYS as readonly string[]).includes(key);
}

/** Includes legacy stage errors, not just the new typed runs.start rejection. */
export function isMissingProviderCredentials(err: unknown): boolean {
  if (rpcErrorKind(err) === 'provider_no_credentials') return true;
  const text = typeof err === 'string' ? err : detailOf(err);
  return /no active credentials/i.test(text);
}

function classifySpecificProviderError(lowered: string): RpcErrorKey | null {
  if (lowered.includes('no active credentials')) return null;
  const hasProviderContext =
    lowered.includes('provider error') ||
    lowered.includes('provider:') ||
    lowered.includes('upstream') ||
    lowered.includes('anthropic') ||
    lowered.includes('openai') ||
    lowered.includes('ollama') ||
    lowered.includes('openrouter') ||
    lowered.includes('deepseek');
  if (
    lowered.includes('model not found') ||
    lowered.includes('unknown model') ||
    lowered.includes('http 404') ||
    lowered.includes('status 404') ||
    (hasProviderContext && (lowered.includes('does not exist') || lowered.includes('404')))
  ) {
    return 'home.errors.model_not_found';
  }
  if (
    lowered.includes('authentication failed') ||
    lowered.includes('stored key could not be read') ||
    lowered.includes('invalid api key') ||
    lowered.includes('no api key is stored') ||
    lowered.includes('missing api key') ||
    lowered.includes('not logged in') ||
    lowered.includes('re-enter it') ||
    (hasProviderContext &&
      (lowered.includes('401') ||
        lowered.includes('403') ||
        lowered.includes('unauthorized') ||
        lowered.includes('forbidden') ||
        lowered.includes('invalid key')))
  ) {
    return 'home.errors.provider_auth';
  }
  if (
    lowered.includes('rate limited') ||
    lowered.includes('rate limit') ||
    lowered.includes('too many requests') ||
    lowered.includes('http 429') ||
    lowered.includes('status 429') ||
    (hasProviderContext && lowered.includes('429'))
  ) {
    return 'home.errors.provider_rate_limited';
  }
  if (
    lowered.includes('quota exhausted') ||
    lowered.includes('insufficient_quota') ||
    lowered.includes('exceeded your current quota') ||
    lowered.includes('http 402') ||
    (hasProviderContext &&
      (lowered.includes('402') || lowered.includes('quota') || lowered.includes('billing')))
  ) {
    return 'home.errors.provider_quota_exhausted';
  }
  if (lowered.includes('budget exceeded')) {
    return 'home.errors.provider_budget_exceeded';
  }
  if (
    lowered.includes('timeout:') ||
    lowered.includes('timed out') ||
    lowered.includes('deadline elapsed') ||
    (hasProviderContext && lowered.includes('timeout'))
  ) {
    return 'home.errors.provider_timeout';
  }
  return null;
}

const PROVIDER_FAILURE_NEEDLES = [
  'provider error',
  'service unavailable',
  'overloaded',
  'bad gateway',
  'gateway timeout',
] as const;

/** True when the daemon message says the model provider itself failed (5xx, overload, outage). */
function isProviderFailure(lowered: string): boolean {
  if (lowered.includes('no active credentials')) return false;
  return PROVIDER_FAILURE_NEEDLES.some((needle) => lowered.includes(needle));
}

/**
 * F-4: the one sentence a decision surface (Inbox gates, team approval) shows for a failed action.
 * Known failures keep their specific plain-language sentence; anything else becomes a generic
 * "could not complete, try again" line. The raw daemon text (`<key>: <detail>`) never reaches the owner.
 */
export function plainRpcErrorMessage(err: unknown, t: Translate): string {
  const described = describeRpcError(err, t);
  const key = described.key === 'home.errors.server_error' ? 'home.errors.action_failed' : described.key;
  return t(key);
}
