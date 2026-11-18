/**
 * Step 3.5c2 O2: the DEFAULT `shouldRetry` of withRetry never retries a redirect Codeep did not follow (a RedirectRefusedError keeps its 3xx status, which the
 * default would otherwise retry like any unknown error). chat() passes its own `shouldRetry`; api/redirectSites.test.ts proves that one with the real withRetry.
 */
import { describe, expect, it } from 'vitest';
import { withRetry } from './retry';
import { ApiError, RedirectRefusedError } from '../api/apiError';

const refusal = { reason: 'foreign' as const, status: 302, method: 'POST', from: 'http://127.0.0.1:1', to: 'http://127.0.0.1:2' };

describe('withRetry with the default shouldRetry', () => {
  it('a RedirectRefusedError: one attempt, the same error out', async () => {
    let attempts = 0;
    const error = new RedirectRefusedError('Box answered HTTP 302 with a redirect to http://127.0.0.1:2; ...', refusal);
    await expect(withRetry(async () => { attempts++; throw error; }, { baseDelay: 1, maxDelay: 1 })).rejects.toBe(error);
    expect(attempts).toBe(1);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(302);
  });

  it('a plain ApiError with a 3xx status is still retried (the class decides, not the status)', async () => {
    let attempts = 0;
    await expect(withRetry(async () => { attempts++; throw new ApiError('x', 302); }, { baseDelay: 1, maxDelay: 1 })).rejects.toBeInstanceOf(ApiError);
    expect(attempts).toBe(3);
  });
});
