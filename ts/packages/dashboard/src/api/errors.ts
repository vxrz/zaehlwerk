/**
 * The page state an API failure maps to (design "States"):
 * - `no-rights`: 401, or 403 `forbidden` ("You do not have access");
 * - `refused`: 403 `not_allowed_by_profile` or 400 `invalid_question`;
 * - `error`: a network failure, 503, or any other server error.
 */
export type PageState = 'no-rights' | 'refused' | 'error';

export type ApiErrorCode =
  | 'forbidden'
  | 'not_allowed_by_profile'
  | 'invalid_question'
  | 'unavailable'
  | 'network'
  | 'server';

export class ApiError extends Error {
  readonly state: PageState;

  constructor(
    readonly code: ApiErrorCode,
    /** HTTP status, 0 when the request never got an answer. */
    readonly status: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ApiError';
    this.state = stateOf(code);
  }
}

function stateOf(code: ApiErrorCode): PageState {
  switch (code) {
    case 'forbidden':
      return 'no-rights';
    case 'not_allowed_by_profile':
    case 'invalid_question':
      return 'refused';
    default:
      return 'error';
  }
}

/** Builds the error for a non-2xx answer from its status and JSON body. */
export function errorFromResponse(status: number, body: unknown): ApiError {
  const b = (typeof body === 'object' && body !== null ? body : {}) as {
    error?: unknown;
    message?: unknown;
  };
  const text =
    typeof b.message === 'string'
      ? b.message
      : typeof b.error === 'string'
        ? b.error
        : `HTTP ${String(status)}`;
  if (status === 401) return new ApiError('forbidden', status, text);
  if (status === 403 && b.error === 'not_allowed_by_profile')
    return new ApiError('not_allowed_by_profile', status, text);
  if (status === 403) return new ApiError('forbidden', status, text);
  if (status === 400 && b.error === 'invalid_question')
    return new ApiError('invalid_question', status, text);
  if (status === 503) return new ApiError('unavailable', status, text);
  return new ApiError('server', status, text);
}
