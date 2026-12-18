# job-queue

Workers claim jobs from a shared table. Unit tests run with `npm test`. `node --no-warnings scripts/stress-claim.mjs` runs two workers against one job and exits non-zero if both claim it.
