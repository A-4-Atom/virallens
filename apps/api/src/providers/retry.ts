export async function withRetry<T>(
  fn: () => Promise<T>,
  options: { maxAttempts?: number; baseDelayMs?: number; label?: string } = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 800;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status?: unknown }).status)
          : undefined;

      const isRetryable =
        status === 429 ||
        (status !== undefined && status >= 500) ||
        /429|503|502|UNAVAILABLE|RESOURCE_EXHAUSTED|rate limit|fetch failed|AbortError|TimeoutError|ECONNRESET|ETIMEDOUT/i.test(
          msg
        );

      if (!isRetryable || attempt === maxAttempts) {
        throw err;
      }

      const jitter = Math.floor(Math.random() * 250);
      const delay = baseDelayMs * Math.pow(2, attempt - 1) + jitter;
      console.warn(
        `[retry] ${options.label ?? 'operation'} attempt ${attempt} failed (${msg}); retrying in ${delay}ms`
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}
