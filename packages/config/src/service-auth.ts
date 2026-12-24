/**
 * The password shared by the API and the OpenCode server.
 * Bun and Node.js read characters such as `$` in an env file differently, so those are refused.
 */
export const SERVICE_AUTH_PATTERN = /^[A-Za-z0-9._~-]{32,}$/;

export const SERVICE_AUTH_RULE = "must be at least 32 letters, digits or . _ ~ -";
