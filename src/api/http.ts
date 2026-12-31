import { ApiError } from '@/lib/api/errors';
import { authenticatedFetch } from '@/lib/api/projects';
import { messageForError, NETWORK_ERROR_MESSAGE } from './errorMessages';

type ErrorBody = { error?: unknown; message?: unknown; retryAfterSeconds?: unknown };

function retryDeadline(res: Response, body: ErrorBody | undefined): number | undefined {
  const value = res.headers?.get('Retry-After')?.trim();
  if (value && /^\d+$/.test(value)) {
    const deadline = Date.now() + Number(value) * 1000;
    if (Number.isSafeInteger(deadline)) return deadline;
  }
  if (value && /^[a-z]/i.test(value)) {
    const date = Date.parse(value);
    if (Number.isFinite(date)) return date;
  }
  const seconds = body?.retryAfterSeconds;
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0) return Date.now() + seconds * 1000;
  return undefined;
}

/** Turns a non-OK response into an ApiError with the API's code and a human message. */
export async function errorFromResponse(res: Response, messages?: Record<string, string>): Promise<ApiError> {
  let body: ErrorBody | undefined;
  try {
    body = (await res.json()) as ErrorBody;
  } catch {
    // Empty or non-JSON body (e.g. a proxy error page): fall back to the status.
  }
  const code = typeof body?.error === 'string' ? body.error : undefined;
  const serverMessage = typeof body?.message === 'string' ? body.message : undefined;
  const retryAt = retryDeadline(res, body);
  return new ApiError({
    message: messageForError(code, res.status, serverMessage, messages, retryAt),
    status: res.status,
    code: code ?? (res.status === 429 ? 'rate_limited' : undefined),
    details: body,
    retryAt,
  });
}

/** `messages` rewords error codes for the caller's context. */
type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
  messages?: Record<string, string>;
  /** Cancels the request, e.g. when the input it was for has changed. */
  signal?: AbortSignal;
  /** What the browser may say about the page that asked (its address can hold a credential). Left to the browser when unset. */
  referrerPolicy?: ReferrerPolicy;
};

/**
 * JSON request against the NovaGift API. `auth: true` attaches the host's
 * session (Studio endpoints); guest endpoints are public.
 */
export async function requestJson<T>(
  path: string,
  { method = 'GET', body, headers, auth = false, messages, signal, referrerPolicy }: RequestOptions = {},
): Promise<T> {
  const init: RequestInit =
    body === undefined
      ? { method, signal, headers }
      : { method, signal, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) };
  if (referrerPolicy) init.referrerPolicy = referrerPolicy;
  let res: Response;
  try {
    res = auth ? await authenticatedFetch(path, init) : await fetch(path, init);
  } catch (error) {
    // authenticatedFetch throws a typed AUTH_REQUIRED error that the UI already understands.
    if ((error as { code?: string })?.code === 'AUTH_REQUIRED') throw error;
    throw new ApiError({ message: NETWORK_ERROR_MESSAGE, isNetworkError: true });
  }
  if (!res.ok) throw await errorFromResponse(res, messages);
  try {
    return (await res.json()) as T;
  } catch (error) {
    // A body that arrived and is not JSON stays what it was: some callers name that case themselves.
    if (error instanceof SyntaxError) throw error;
    // The answer began and did not arrive whole: a stall after the headers that runs into the request's time
    // limit, or a cut connection. For the caller that is a lost answer like any other.
    throw new ApiError({ message: NETWORK_ERROR_MESSAGE, isNetworkError: true });
  }
}

// What browsers say when fetch cannot reach the server (Chrome, Firefox, Safari, React Native).
const FETCH_FAILED = /failed to fetch|networkerror|load failed|network request failed/i;

/** The message to show for any thrown value; a raw fetch failure reads as a connection problem. */
export function errorText(error: unknown): string {
  if (error instanceof TypeError && FETCH_FAILED.test(error.message)) return NETWORK_ERROR_MESSAGE;
  return error instanceof Error && error.message ? error.message : 'Something went wrong. Please try again.';
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof ApiError ? error.code : undefined;
}
