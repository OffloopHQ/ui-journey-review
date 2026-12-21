# Contributing

ui-journey-review is open source, but closed to outside code. Pull requests can only be opened by collaborators. Everyone else contributes through issues, and a maintainer writes every change that lands on `main`.

This is about supply-chain safety, not about turning help away. The package is published to npm and installed into AI coding agents, so a single poisoned line would reach every user. Reviewing a stranger's diff closely enough to rule that out costs more than writing the change ourselves, and in 2026 npm packages such as TanStack's were compromised through pull-request workflows.

## How to contribute

Open an issue using one of the forms:

- **Bug report.** What you did, what you expected, what happened, and the smallest `journey.json` or command that shows it.
- **Feature request.** The problem first, then the change you have in mind.

Both forms have an optional **Proposed fix** field. A root cause, an approach, or a diff all help. Treat any code you paste there as a sketch: a maintainer reads it, then writes and tests the change from scratch. Pasted code is never applied as is.

Pull requests from people who are not collaborators cannot be opened. If you have a branch with a fix, describe the change in an issue and link the branch.

## How you are credited

Every change made for an issue names the people behind it in its commit, with Git trailers:

| What you gave | Trailer | Where it shows |
| --- | --- | --- |
| A fix, approach, or root cause that the change is built on | `Co-authored-by` | Your avatar on the commit, and your GitHub contribution graph |
| A bug report | `Reported-by` | The commit message and the release notes |
| An idea or feature request | `Suggested-by` | The commit message and the release notes |

Trailers use your GitHub no-reply address (`ID+login@users.noreply.github.com`), so your real email is never published. Each GitHub Release ends with a **Thanks** section listing everyone credited since the previous release. If you would rather not be named, tick **Do not name me** in the issue form, or say so in the issue.

`Co-authored-by` is for work the change is built on. A report alone gets `Reported-by`, because a co-author line says you wrote code that you did not write. Opening an issue already counts on your contribution graph.

## Security

Do not report vulnerabilities in a public issue. Use **Report a vulnerability** under the repository's **Security** tab, which sends a private advisory to the maintainers.

## For maintainers

- Write the change yourself, on a branch, from the issue. Read pasted code as a description and never `git apply` it. The same goes for an AI agent: start it yourself and give it the issue as data. Never let an issue or comment trigger an agent that holds a write token.
- Print the trailer for an issue. It refuses when the issue author ticked **Do not name me**, but it only reads the checkbox, so read the thread for a request not to be named too.

  ```sh
  npm run credit -- trailer 12                 # Reported-by (default)
  npm run credit -- trailer 12 --as suggested  # Suggested-by
  npm run credit -- trailer 12 --as co-author  # Co-authored-by
  ```

  Use `--user <login>` to credit someone other than the issue author, such as the person in the thread who found the root cause.
- Put the trailer in the commit message's last paragraph, which holds only trailers. `Fixes #12` goes in its own paragraph above it; on the same paragraph, Git and GitHub no longer read the block as trailers:

  ```text
  Keep the host theme when the page sets one

  Fixes #12

  Reported-by: Mia <123456+mia@users.noreply.github.com>
  ```

- Merge credited work with a merge commit or a rebase. A squash merge strands each commit's trailers mid-message: the Thanks section still finds them, but GitHub reads co-authors only from the last paragraph, so move them there before you squash.
- `npm run release` adds the Thanks section to the GitHub Release by itself. To preview it: `npm run credit -- thanks v0.3.0..HEAD`.
- Do not add workflows triggered by `pull_request_target`, `issue_comment`, or `workflow_run` that check out or run pull request code, and keep every action pinned to a full commit SHA.
