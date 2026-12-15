export async function sendWithRetry(send, options = {}) {
  const maxAttempts = options.maxAttempts ?? 3;
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await send(attempt);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
