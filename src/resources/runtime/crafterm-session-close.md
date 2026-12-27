---
description: "Close this Claude session in Crafterm when nothing is left to do: mark its tab as done and unload the terminal"
---

# /crafterm-session-close

Use this when the user asks for it ("bitti ise kapat", "kapat session", "close this session"), or answers yes ("kapat", "evet") to your question whether the session should be closed. Never use it on your own.

1. Check that nothing is left. In a git repository:
   - uncommitted changes: `git status --porcelain`
   - an open pull request of this branch: `gh pr view --json number,state,url,headRefOid` (no pull request is fine)
   - commits that were not delivered: run `git fetch`, then `git log --oneline HEAD --not --remotes`. Commits listed there still count as delivered when the pull request is `MERGED` and its `headRefOid` equals `git rev-parse HEAD`: they were squashed, or the remote branch is gone. A repository without a remote (`git remote` prints nothing) has nothing to push and no pull request: skip both checks

   Everywhere: background tasks and subagents of this session that still run.
2. If something is left, or a check failed for another reason than that there is nothing to check, do not close. Say in the user's language what is left and ask whether to close anyway. Go on only when the user says so. Do not commit, push, merge, stop or delete anything for this.
3. If nothing is left, or the user said to close anyway, say in one short sentence in the user's language that the session closes now. Then run this as the very last action of the turn:

   ```bash
   ~/.claude/scripts/crafterm-session-close.sh
   ```

   Run nothing after it, and write nothing more. Crafterm waits until the turn is over, marks the tab as done and unloads the terminal. The worktree, the branch and the session itself stay.
4. If the script fails, say why in one sentence. The session then stays open.
