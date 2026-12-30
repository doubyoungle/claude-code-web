import { NextResponse } from "next/server";

// Use the same mapping for realpath, stat, listing and creation. Native errors
// can include absolute paths, usernames and platform-specific details.
export function directoryFailure(cause: unknown, action: "browse" | "create") {
  const reply = (status: number, error: string) => NextResponse.json({ error }, { status });
  const code = (cause as NodeJS.ErrnoException | null)?.code;
  if (code === "EACCES" || code === "EPERM") return reply(403, "Permission denied");
  if (code === "ENOENT") {
    return reply(404, action === "create" ? "Parent directory does not exist" : "Directory does not exist");
  }
  if (code === "ENOTDIR") return reply(400, "Path is not a directory");
  if (code === "EINVAL" || code === "ENAMETOOLONG" || code === "ERR_INVALID_ARG_VALUE") {
    return reply(400, action === "create" ? "Directory name is invalid" : "Directory path is invalid");
  }
  if (action === "create") {
    if (code === "EEXIST") return reply(409, "A file or directory with this name already exists");
    if (cause instanceof SyntaxError) return reply(400, "Invalid JSON");
    if (cause instanceof Error && (cause.message === "Directory name must be a single folder name" ||
      cause.message === "Parent path is not a directory")) return reply(400, cause.message);
    return reply(500, "Unable to create directory");
  }
  return reply(500, "Unable to read directory");
}
