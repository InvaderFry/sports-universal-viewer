// Zod-free so runtime code can import it without bundling zod.
export type FetchErrorKind = 'auth' | 'rate_limited' | 'upstream' | 'timeout' | 'parse';

/** Thrown by adapters/clients; carries the plan's FetchError classification. */
export class AdapterError extends Error {
  constructor(
    public readonly kind: FetchErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'AdapterError';
  }
}
