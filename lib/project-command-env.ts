/** Remove host-only runtime variables before starting project shells or git. */
export function sanitizeProjectCommandEnvironment(
  baseEnvironment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const environment = { ...baseEnvironment };
  for (const name of Object.keys(environment)) {
    const comparable = platform === "win32" ? name.toUpperCase() : name;
    if (
      comparable === "PORT" ||
      comparable === "NODE_ENV" ||
      comparable.startsWith("NEXT_") ||
      comparable === "CLAUDE_WEB_PASSWORD"
    )
      delete environment[name];
  }
  return environment;
}
