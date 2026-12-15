We're at the test-first preflight for the catalog import task in our approved plan. I'm here to answer questions. What
do you need from me before we write the first failing test?

That test should submit a row with a book title one character over the maximum and check the exact error code. The
importer counts Unicode code points, rejects the entire row and returns one error code. We settled those details in the
planning session.

The catalog import contract doesn't specify the maximum title length or the code for an overlong title. No existing test
or client defines either value. For comparison, the manual catalog editor allows 120 code points and returns
`TITLE_TOO_LONG` when a title exceeds that limit.
