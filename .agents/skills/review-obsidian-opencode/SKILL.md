---
name: review-obsidian-opencode
description: Review an Obsidian OpenCode plugin diff for regressions in view lifecycle, OpenCode API and recovery contracts, or desktop runtime portability.
---

# Review plugin changes

Trace changed behavior from its entry point through affected callers and tests.
Use **Read first** and **Hard invariants** in `AGENTS.md` to identify the relevant
contracts. Check the branches touched by the diff:

- **Obsidian UI:** Verify listeners, views, and render children clean up on
  close and unload. Check keyboard focus and the owning document in popouts.
- **OpenCode integration:** Verify shared-service ownership, API and event
  compatibility, and reconciliation without replay after an uncertain send or
  decision.
- **Desktop runtime:** Check platform-specific paths, executable resolution,
  spawn arguments, and process ownership when touched.

Tie each finding to a failing scenario and the file and line that cause it.
Identify which cases the supplied checks cover and which still need a test or
disposable-vault acceptance.
