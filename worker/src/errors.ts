export class NonRetryableError extends Error {
  readonly nonRetryable = true;

  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableError';
  }
}

export function isNonRetryableError(err: unknown): boolean {
  return err instanceof NonRetryableError || (typeof err === 'object' && err !== null && (err as any).nonRetryable === true);
}
