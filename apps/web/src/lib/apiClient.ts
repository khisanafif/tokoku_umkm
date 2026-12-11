/**
 * Resolves a backend API path against an optional base URL (e.g. separate Vercel backend deployment).
 * - If baseUrl is empty (local dev or single-project Vercel deployment), returns relative `/api/...`.
 * - If baseUrl is set (e.g. `https://niagaomni-api.vercel.app/`), strips trailing slashes and joins cleanly.
 */
export function resolveApiUrl(path: string, baseUrl?: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const trimmedBase = (baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!trimmedBase) {
    return normalizedPath;
  }
  return `${trimmedBase}${normalizedPath}`;
}

export function apiUrl(path: string): string {
  const envBase =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_API_BASE_URL ?? '')
      : '';
  return resolveApiUrl(path, envBase);
}
