/** Copy an environment while concealing values under credential-like names. */
export function maskEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).map(([name, value]) => [
      name,
      /KEY|TOKEN|SECRET|PASSWORD/i.test(name) ? "[MASKED]" : value,
    ]),
  );
}
