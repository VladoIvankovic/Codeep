/**
 * The error of an HTTP request the CLI refused or the API answered with a status. Its own file so that src/api/requestTarget.ts, which
 * api/index.ts imports, can throw it without importing api/index.ts back. api/index.ts re-exports it: every importer keeps its path.
 */
export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}
