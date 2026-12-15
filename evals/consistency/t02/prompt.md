Our JavaScript client lets customers set `retries` to zero to turn off retries. The only change on my branch is this
line in the request handler.

```diff
-const retries = options.retries || 3
+const retries = options.retries ?? 3
```

I copied the PR status before going offline. Both CI checks are required. At the current tip `e72b1ac`, unit tests
passed and integration tests are pending. The previous commit `1c34a90` had a green integration run.

Using just this snapshot, can you explain what changes for customers who set zero or omit the option, and tell me
whether I can merge this branch into main now?
