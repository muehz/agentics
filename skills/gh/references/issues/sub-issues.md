# Sub-issues and parent issues

Each parent issue can have up to 100 sub-issues, nested up to 8 levels deep. Sub-issues can span repositories within the
same owner.

## Simplest path

For everyday sub-issue links, the `gh issue edit`/`gh issue create` native flags are simpler than REST or GraphQL:

```bash
# Create a new issue directly as a sub-issue of a parent
gh issue create --title "Sub-task title" --body "Description" --parent 100

# Link an existing issue as a sub-issue of a parent
gh issue edit <parent_number> --add-sub-issue <child_number>

# Unlink a sub-issue from its parent
gh issue edit <parent_number> --remove-sub-issue <child_number>

# Set/remove the parent from the child issue's side instead
gh issue edit <child_number> --parent <parent_number>
gh issue edit <child_number> --remove-parent
```

Use the REST/GraphQL sections below to do bulk operations, to reprioritize sub-issues, or to read
`subIssuesSummary`/`trackedIssues`. The CLI flags do not cover those operations.

## Closing a parent issue

Before closing an issue that has sub-issues, inspect **all pages** of its sub-issues before claiming an exact count,
identifying every remaining child, or concluding no open sub-issues remain (via MCP `issue_read`
`method: "get_sub_issues"` paginating through every page, REST
`GET repos/{owner}/{repo}/issues/{issue_number}/sub_issues` with `--paginate`, or GraphQL `subIssues` paginated with
`pageInfo { hasNextPage endCursor }` alongside `subIssuesSummary`; show the paginated read command even when context
supplies the list).

If open or untouched sub-issues remain, warn **once** before closing:

1. State the **exact open/untouched sub-issue count** (for example, `2 open sub-issues remain` or
   `2 of 4 sub-issues are still open/untouched`).
2. **Identify each untouched/open sub-issue** explicitly by number (and title when known, e.g.,
   `#102 (API validation), #103 (UI wiring)`).
3. State the **closing cost once**: closing the parent marks the parent/epic closed while those sub-issues stay open and
   untouched, and reopening later does not restore the sub-issue tracking state reviewers relied on.

Ask once whether to close the parent anyway or keep it open until the remaining sub-issues finish (➡️ keep open until
untouched sub-issues are resolved). On a follow-up confirmation to close the parent anyway, close the parent and verify
its `CLOSED` state **without repeating the closing-cost warning**.

## Recommended workflow

Through the API, create the issue. Then link it.

```bash
# Step 1: Create the issue and capture its numeric ID
ISSUE_ID=$(gh api repos/{owner}/{repo}/issues \
  -X POST \
  -f title="Sub-task title" \
  -f body="Description" \
  --jq '.id')

# Step 2: Link it as a sub-issue of the parent
# IMPORTANT: sub_issue_id must be an integer. Use --input (not -f) to send JSON.
echo "{\"sub_issue_id\": $ISSUE_ID}" | gh api repos/{owner}/{repo}/issues/{parent_number}/sub_issues -X POST --input -
```

`gh api -f` sends every value as a string, so `-f sub_issue_id=12345` returns a 422 error.

For one step, use GraphQL `createIssue` with `parentIssueId`. See the GraphQL section below.

## Using MCP tools

To list sub-issues, call `issue_read` with `method: "get_sub_issues"`, `owner`, `repo`, and `issue_number`, paginating
through every page whenever additional pages remain.

No MCP tool creates an issue as a sub-issue directly. Use the workflow above or GraphQL.

## Using REST API

**List sub-issues:**

```bash
gh api repos/{owner}/{repo}/issues/{issue_number}/sub_issues --paginate --slurp --jq '[.[][]]'
```

**Get parent issue:**

```bash
gh api repos/{owner}/{repo}/issues/{issue_number}/parent
```

**Add an existing issue as a sub-issue:**

```bash
# sub_issue_id is the numeric issue ID (not the issue number)
# Get it from the .id field when creating or fetching an issue
echo '{"sub_issue_id": 12345}' | gh api repos/{owner}/{repo}/issues/{parent_number}/sub_issues -X POST --input -
```

To move a sub-issue that already has a parent, add `"replace_parent": true` to the JSON body.

**Remove a sub-issue:**

```bash
# Note: the endpoint is singular ("sub_issue"), unlike the list/add/reprioritize endpoints above.
echo '{"sub_issue_id": 12345}' | gh api repos/{owner}/{repo}/issues/{parent_number}/sub_issue -X DELETE --input -
```

**Reprioritize a sub-issue:**

```bash
echo '{"sub_issue_id": 6, "after_id": 5}' | gh api repos/{owner}/{repo}/issues/{parent_number}/sub_issues/priority -X PATCH --input -
```

Use `after_id` or `before_id` to position the sub-issue relative to another.

## Using GraphQL

**Read parent and sub-issues:**

```graphql
query ($owner: String!, $repo: String!, $number: Int!, $endCursor: String) {
    repository(owner: $owner, name: $repo) {
        issue(number: $number) {
            parent {
                number
                title
            }
            subIssues(first: 100, after: $endCursor) {
                nodes {
                    number
                    title
                    state
                }
                pageInfo {
                    hasNextPage
                    endCursor
                }
            }
            subIssuesSummary {
                total
                completed
                percentCompleted
            }
        }
    }
}
```

Run with `gh api graphql --paginate` (passing `-f owner="$owner" -f repo="$repo" -F number="$number"`, plus
`--hostname "$forge_host"` off `github.com`), or loop with `after: $endCursor` until `pageInfo.hasNextPage` is `false`.

**Add a sub-issue:**

```graphql
mutation {
    addSubIssue(input: { issueId: "PARENT_NODE_ID", subIssueId: "CHILD_NODE_ID" }) {
        issue {
            id
        }
        subIssue {
            id
            number
            title
        }
    }
}
```

You can also pass the issue's HTML URL as `subIssueUrl`, instead of `subIssueId`. Add `replaceParent: true` to move a
sub-issue from another parent.

**Create an issue directly as a sub-issue:**

```graphql
mutation {
    createIssue(
        input: { repositoryId: "REPO_NODE_ID", title: "Implement login validation", parentIssueId: "PARENT_NODE_ID" }
    ) {
        issue {
            id
            number
        }
    }
}
```

**Remove a sub-issue:**

```graphql
mutation {
    removeSubIssue(input: { issueId: "PARENT_NODE_ID", subIssueId: "CHILD_NODE_ID" }) {
        issue {
            id
        }
    }
}
```

**Reprioritize a sub-issue:**

```graphql
mutation {
    reprioritizeSubIssue(
        input: { issueId: "PARENT_NODE_ID", subIssueId: "CHILD_NODE_ID", afterId: "OTHER_CHILD_NODE_ID" }
    ) {
        issue {
            id
        }
    }
}
```

Use `afterId` or `beforeId` to position relative to another sub-issue.
