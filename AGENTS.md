# Repository agent rules

All development in this repository must follow [docs/GITFLOW.md](docs/GITFLOW.md).

## Non-negotiable rules

- `main` is production-only; `dev` is the integration branch. Do not develop directly on either branch.
- New work starts on `feature/<short-name>` from `dev`. Emergency production fixes start on `hotfix/<version-or-issue>` from `main` and merge back into both `main` and `dev`.
- The current remote branches are considered P0-unsafe until this local baseline has passed every release gate and has been published. Do not pull, merge, rebase, or copy code from a remote branch into the local baseline.
- Never overwrite unrelated working-tree changes. Inspect `git status -sb` and `git diff` before staging, and stage only files in scope.
- Before merging to `dev`: run `npm run lint` and `npm test`. Before merging or tagging `main`: also run `npm run check:ui`, `npm run pack`, and `npm run smoke:pack` on Windows.
- A release tag is an annotated `vMAJOR.MINOR.PATCH` tag on `main`. The tag version and `package.json` version must match.
- Publishing is allowed only after the local package and packaged smoke tests pass. GitHub Releases must contain the Windows installer and portable executable.
- P0/data-safety behavior must not be weakened: workspace path confinement, API token checks, conflict detection, crash drafts, round-trip save guard, and dirty-document shutdown handling all require regression coverage.

If a requested shortcut conflicts with these rules, stop and explain the conflict instead of silently bypassing the release gates.
