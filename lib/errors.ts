export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A Node.js system error's `code`, such as `ENOENT`. */
export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

// A route and the editor can load separate copies of the upload helper.
// Recognize this specific refusal by code, never by constructor or arbitrary status.
const READ_ONLY_FILE = "ERR_FILE_READ_ONLY";
const READ_ONLY_MESSAGE = "File is read-only";

export function readOnlyFileError() {
  return Object.assign(new Error(READ_ONLY_MESSAGE), { code: READ_ONLY_FILE });
}

/**
 * The HTTP statuses a refusal answers with: 400 for a request that cannot be carried out as
 * asked (a bad argument, an unknown command), 404 for a session that does not exist, and 409
 * for one the session's state refuses now (it is running, being copied, its folder is gone).
 */
export type RefusalStatus = 400 | 404 | 409;

const REFUSAL_STATUSES: ReadonlySet<number> = new Set<RefusalStatus>([400, 404, 409]);

/**
 * A request refused, which is no fault of the server: the route answers with `status` instead
 * of 500. A plain Error with fields, read by `httpErrorStatus()`, never a class to test with
 * `instanceof`: the wrapper that throws it may come from another route's bundle (the events
 * route starts most wrappers), so class identity differs between routes. `refusal: true` marks
 * it as one: an error from the SDK or a provider may carry a `status` of its own (a provider's
 * 401 or 429), which is not this server's answer.
 */
export function refusal(
  message: string,
  status: RefusalStatus,
): Error & { status: RefusalStatus; refusal: true } {
  return Object.assign(new Error(message), { status, refusal: true as const });
}

function isSystemFileError(error: unknown): error is NodeJS.ErrnoException {
  if (!(error instanceof Error)) return false;
  const fields = error as NodeJS.ErrnoException & { dest?: unknown };
  return (
    typeof fields.path === "string" ||
    typeof fields.dest === "string" ||
    typeof fields.syscall === "string" ||
    /^[A-Z][A-Z0-9_]+: /.test(fields.message)
  );
}

/**
 * A client-facing message for a filesystem error. Node's errno messages embed
 * the server's absolute paths (`rename 'C:\\...' -> 'C:\\...'`), so known codes
 * become short generic text and unknown system errors fall back to a generic
 * failure instead of echoing the path. Application errors keep their message.
 */
export function fileOperationMessage(error: unknown): string {
  if (errorCode(error) === READ_ONLY_FILE) return READ_ONLY_MESSAGE;
  if (!isSystemFileError(error)) return errorMessage(error);
  switch (error.code) {
    case "EPERM":
    case "EACCES":
    case "EROFS":
      return "Permission denied";
    case "ENOENT":
    case "ENOTDIR":
      return "File not found";
    case "EEXIST":
      return "Already exists";
    case "EINVAL":
      return "Invalid file name";
    case "ENAMETOOLONG":
      return "File name too long";
    case "ENOSPC":
      return "No space left on device";
    case "EBUSY":
      return "File is busy";
    default:
      return "File operation failed";
  }
}

/** HTTP status for a filesystem error surfaced by a files route. */
export function fileOperationStatus(error: unknown): number {
  if (errorCode(error) === READ_ONLY_FILE) return 403;
  if (!isSystemFileError(error)) return 500;
  switch (error.code) {
    case "EPERM":
    case "EACCES":
    case "EROFS":
      return 403;
    case "ENOENT":
    case "ENOTDIR":
      return 404;
    case "EEXIST":
    case "EBUSY":
      return 409;
    case "EINVAL":
    case "ENAMETOOLONG":
      return 400;
    default:
      return 500;
  }
}

/** The status a route answers a thrown error with: a refusal's own, else 500. */
export function httpErrorStatus(error: unknown): number {
  const fields = error as { status?: unknown; refusal?: unknown } | null | undefined;
  return fields?.refusal === true && typeof fields.status === "number" && REFUSAL_STATUSES.has(fields.status)
    ? fields.status
    : 500;
}
