/** True when the address only accepts connections from this machine. */
export const isLoopbackHost = (host) => ['127.0.0.1', 'localhost', '::1'].includes(host);

/**
 * Sky can spend API credits and (optionally) run code, so refusing to start on a public
 * address without a password is safer than a warning that nobody reads.
 * Returns an error message, or null when the configuration is acceptable.
 */
export function exposureProblem({ host, token, allowOpen }) {
  if (isLoopbackHost(host)) return null;
  if (token && token.length >= 12) return null;
  if (token) return 'SKY_ACCESS_TOKEN is too short: use at least 12 characters.';
  if (allowOpen) return null;
  return (
    `Sky is configured to listen on ${host} (reachable from the network) but SKY_ACCESS_TOKEN is not set.\n` +
    '  Anyone who can reach it could spend your API credits. Set SKY_ACCESS_TOKEN (12+ characters),\n' +
    '  or bind to 127.0.0.1, or set SKY_ALLOW_OPEN=1 if the network itself is already protected.'
  );
}
