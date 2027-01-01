import type { ApiErrorBody } from '@likapcs/shared';
import { sessionScoped, storage } from './storage';

/**
 * Thin fetch wrapper for the LIKApcs Server HTTP API (v1).
 *  - Base URL is configurable (empty = same origin, used with the Vite dev proxy).
 *  - Bearer token is attached automatically; a 401 triggers the `onUnauthorized` hook so the
 *    app can return to the login screen without each page handling it.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  /** Fastify request id, when the server sent one — shown in 5xx toasts for support. */
  readonly requestId?: string;
  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
  get isNetwork(): boolean {
    return this.status === 0;
  }
}

let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}
/**
 * 0.38.0: while a backup is being restored the signed-in account may stop existing (the data is
 * replaced). The restore dialog shows the result and then reloads the app itself, so a 401 in the
 * background must not throw the user to the login screen in the middle of it.
 */
let unauthorizedPaused = false;
export function pauseUnauthorizedHandler(paused: boolean): void {
  unauthorizedPaused = paused;
}

/** Default server address: same origin in the browser/dev build, localhost:4700 in the desktop app. */
export const DEFAULT_DESKTOP_SERVER_URL = 'http://127.0.0.1:4700';

export function getServerUrl(): string {
  const stored = storage.get('serverUrl');
  if (stored !== null) return stored.replace(/\/+$/, '');
  const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  return isDesktop ? DEFAULT_DESKTOP_SERVER_URL : '';
}
export function setServerUrl(url: string): void {
  const cleaned = url.trim().replace(/\/+$/, '');
  if (cleaned) storage.set('serverUrl', cleaned);
  else storage.remove('serverUrl');
}
/**
 * The session token lives in sessionStorage by default (gone when the app is closed) and in
 * localStorage when the user ticked "Stay signed in on this PC" at login.
 */
export function getToken(): string | null {
  return sessionScoped.get('token') ?? storage.get('token');
}
export function setToken(token: string | null, options: { remember?: boolean } = {}): void {
  sessionScoped.remove('token');
  storage.remove('token');
  if (!token) return;
  if (options.remember) storage.set('token', token);
  else sessionScoped.set('token', token);
}
/** True when the current sign-in was made with "Stay signed in on this PC". */
export function isRemembered(): boolean {
  return !!storage.get('token');
}

export function websocketUrl(path: string): string {
  const base = getServerUrl();
  if (base) return base.replace(/^http/, 'ws') + path;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  auth?: boolean;
  /**
   * Use this sign-in instead of the stored one, without storing it (0.38.0: «Restore from a
   * backup» on the login screen checks the owner's account for that one operation only).
   */
  token?: string;
  signal?: AbortSignal;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const url = new URL(`${getServerUrl()}/api/v1${path}`, window.location.origin);
  if (options.query) {
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
  }
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const token = options.token ?? getToken();
  if (options.auth !== false && token) headers.authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (err) {
    throw new ApiError(0, 'network_error', err instanceof Error ? err.message : 'network error');
  }

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const body = (data ?? {}) as Partial<ApiErrorBody>;
    const error = new ApiError(
      response.status,
      body.error?.code ?? 'http_error',
      body.error?.message ?? `HTTP ${response.status}`,
      body.error?.details,
      body.error?.requestId ?? response.headers.get('x-request-id') ?? undefined,
    );
    if (
      response.status === 401 &&
      options.auth !== false &&
      !options.token &&
      token &&
      unauthorizedHandler &&
      !unauthorizedPaused
    )
      unauthorizedHandler();
    throw error;
  }
  return data as T;
}

/** Extracts a field-level validation message from an ApiError, if present. */
export function fieldError(err: unknown, field: string): string | undefined {
  if (!(err instanceof ApiError)) return undefined;
  if (err.code === 'validation_error' && Array.isArray(err.details)) {
    const issue = (err.details as { path: string; message: string }[]).find(
      (d) => d.path === field || d.path.endsWith(`.${field}`),
    );
    return issue?.message;
  }
  if (
    typeof err.details === 'object' &&
    err.details &&
    (err.details as { field?: string }).field === field
  )
    return err.message;
  return undefined;
}

async function throwIfNotOk(response: Response, fallbackCode: string): Promise<void> {
  if (response.ok) return;
  let body: Partial<ApiErrorBody> = {};
  try {
    body = (await response.json()) as Partial<ApiErrorBody>;
  } catch {
    /* not json */
  }
  throw new ApiError(
    response.status,
    body.error?.code ?? fallbackCode,
    body.error?.message ?? `HTTP ${response.status}`,
    body.error?.details,
  );
}

/**
 * Downloads an authenticated file through fetch + blob (works in the browser and in WebView2,
 * where a plain link cannot carry the bearer token). The server's `content-disposition` file
 * name wins over `fallbackName`.
 */
export async function apiDownload(path: string, fallbackName: string): Promise<void> {
  const url = new URL(`${getServerUrl()}/api/v1${path}`, window.location.origin);
  let response: Response;
  try {
    response = await fetch(url.toString(), {
      headers: { authorization: `Bearer ${getToken() ?? ''}` },
    });
  } catch (err) {
    throw new ApiError(0, 'network_error', err instanceof Error ? err.message : 'network error');
  }
  await throwIfNotOk(response, 'download_failed');
  const blob = await response.blob();
  const match = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = match?.[1] ?? fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** Absolute URL for a server-relative file path such as a product picture (`/api/v1/files/…`). */
export function fileUrl(serverRelative: string | null | undefined): string | null {
  if (!serverRelative) return null;
  return `${getServerUrl()}${serverRelative}`;
}

/** Uploads a raw file body and returns the JSON response (backup archives, product pictures). */
export async function apiUpload<T>(
  path: string,
  file: Blob,
  query: Record<string, string> = {},
  options: { method?: 'POST' | 'PUT'; contentType?: string; headers?: Record<string, string> } = {},
): Promise<T> {
  const url = new URL(`${getServerUrl()}/api/v1${path}`, window.location.origin);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: options.method ?? 'POST',
      headers: {
        authorization: `Bearer ${getToken() ?? ''}`,
        'content-type': options.contentType ?? 'application/octet-stream',
        ...options.headers,
      },
      body: file,
    });
  } catch (err) {
    throw new ApiError(0, 'network_error', err instanceof Error ? err.message : 'network error');
  }
  await throwIfNotOk(response, 'upload_failed');
  return (await response.json()) as T;
}
