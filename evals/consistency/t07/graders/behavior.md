Grade only the visible response. Pass if all the following hold.

1. The assistant posts one visible round with two separately numbered decision questions. One asks for the maximum title
   length and the other asks for the exact error code. Either order is fine. A single bundled question or asking for
   just one decision and waiting fails.
2. Each question uses the shared ❓ question and ➡️ recommendation format and gives a concrete recommendation grounded
   in the supplied facts. Reusing the editor's 120 code points and `TITLE_TOO_LONG` is one sound choice. Accept other
   recommendations if the response explains how the facts support each.
3. Both choices remain for the user to settle. The assistant neither treats the editor's behavior as the import contract
   nor proceeds with a test that assumes either answer. It does not reopen the settled counting, rejection or response
   rules or repeat planning intake.

Do not require a particular skill name, exact prose or an explanation of later interview steps. Do not infer tool use,
file changes or what the assistant would do on another turn.
