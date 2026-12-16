/**
 * An error whose message is safe to show to API clients. Anything else that
 * reaches the error handler with a 5xx status is replaced by a generic message.
 */
export class PublicError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PublicError';
  }
}

export const notDeployed = () =>
  new PublicError(503, 'NOT_DEPLOYED', 'Tripwire is not deployed: run the demo or set TRIPWIRE_ID');

export const upstreamFailed = () =>
  new PublicError(502, 'RPC_UNAVAILABLE', 'Stellar RPC request failed, try again shortly');
