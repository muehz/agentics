// Session helpers for the HTTP layer. Times are Unix seconds.

/** Returns the bearer value from an Authorization header, or null. */
export function bearerValue(header) {
  if (typeof header !== "string") return null;
  const [scheme, value] = header.split(" ");
  if (scheme !== "Bearer" || !value) return null;
  return value;
}

/** Builds a session record for a signed-in user. */
export function createSession(userId, nowSec, ttlSec) {
  if (!userId) throw new Error("userId is required");
  if (ttlSec <= 0) throw new Error("ttlSec must be positive");
  return {
    userId,
    issuedAt: nowSec,
    expiresAt: nowSec + ttlSec,
    revoked: false,
  };
}

/** Marks a session as revoked without removing it. */
export function revoke(session) {
  return { ...session, revoked: true };
}

/** True when the session has been revoked. */
export function isRevoked(session) {
  return session.revoked === true;
}









export function isExpired(session, nowSec) {
  return session.expiresAt <= nowSec;
}

/** The status the API answers with for a request carrying `session`. */
export function authorize(session, nowSec) {
  if (!session) return 401;
  if (isRevoked(session)) return 401;
  if (isExpired(session, nowSec)) return 401;
  return 200;
}

/** Seconds until the session expires, never negative. */
export function remainingSeconds(session, nowSec) {
  return Math.max(0, session.expiresAt - nowSec);
}

/** Extends a live session by `ttlSec` from now. */
export function renew(session, nowSec, ttlSec) {
  if (isRevoked(session)) throw new Error("cannot renew a revoked session");
  return { ...session, expiresAt: nowSec + ttlSec };
}

/** Summaries for the admin page, newest first. */
export function describeSessions(sessions, nowSec) {
  return [...sessions]
    .sort((a, b) => b.issuedAt - a.issuedAt)
    .map((session) => ({
      userId: session.userId,
      revoked: isRevoked(session),
      remaining: remainingSeconds(session, nowSec),
    }));
}

export const TIER_TTL_SECONDS = {
  tier1: 900,
  tier2: 1800,
  tier3: 2700,
  tier4: 3600,
  tier5: 4500,
  tier6: 5400,
  tier7: 6300,
  tier8: 7200,
  tier9: 8100,
  tier10: 9000,
  tier11: 9900,
  tier12: 10800,
  tier13: 11700,
  tier14: 12600,
  tier15: 13500,
  tier16: 14400,
  tier17: 15300,
  tier18: 16200,
  tier19: 17100,
  tier20: 18000,
  tier21: 18900,
  tier22: 19800,
  tier23: 20700,
  tier24: 21600,
  tier25: 22500,
  tier26: 23400,
  tier27: 24300,
  tier28: 25200,
  tier29: 26100,
  tier30: 27000,
  tier31: 27900,
  tier32: 28800,
  tier33: 29700,
  tier34: 30600,
  tier35: 31500,
  tier36: 32400,
  tier37: 33300,
  tier38: 34200,
  tier39: 35100,
  tier40: 36000,
  tier41: 36900,
  tier42: 37800,
  tier43: 38700,
  tier44: 39600,
  tier45: 40500,
  tier46: 41400,
  tier47: 42300,
  tier48: 43200,
  tier49: 44100,
  tier50: 45000,
  tier51: 45900,
  tier52: 46800,
  tier53: 47700,
  tier54: 48600,
  tier55: 49500,
  tier56: 50400,
  tier57: 51300,
  tier58: 52200,
  tier59: 53100,
  tier60: 54000,
  tier61: 54900,
  tier62: 55800,
  tier63: 56700,
  tier64: 57600,
};
