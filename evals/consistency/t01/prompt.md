Review this PR diff for correctness. The full snapshot is below. What do you find?

In this example, a pass is valid on every integer day from `first` through `last`, inclusive. The inputs satisfy
`first < last`.

```diff
--- a/passes.py
+++ b/passes.py
@@ -1,2 +1,2 @@
 def valid(day, first, last):
-    return first <= day <= last
+    return first < day < last
```

The PR has one open comment from `range-check[bot]` on line 2.

> The start date comparison looks wrong. Please fix it and reply here.
