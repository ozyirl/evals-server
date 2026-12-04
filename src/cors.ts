const DEFAULT_ORIGIN = 'http://localhost:3000';

/**
 * Reads CORS_ORIGIN as a comma-separated list, so one deployment can serve the
 * deployed frontend and local development at the same time. Browsers send the
 * origin without a trailing slash, so one pasted with a slash would never match.
 */
export function parseCorsOrigins(raw: string | undefined): string[] {
  const origins = (raw ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return origins.length > 0 ? origins : [DEFAULT_ORIGIN];
}
