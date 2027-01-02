# Roadmap

## 2.0.0 (built, in testing)

Recording other apps (Window and Screen), command palette, shared steps, run mode (keys, resume, PDF record), versions (compare any two), crop other steps, capture size cap, starter templates, alt text, lock new redactions. Real-browser checks are in TESTING.md.

Working list for upcoming releases. Not shipped in the extension zips.

## 1.3.0 (built, in testing)

1.2.0 was built and tested but never published, so 1.3.0 is the first release after 1.1.0 and includes everything from 1.2.0. The changelog keeps a separate 1.2.0 entry.

Done in 1.3.0:
- Templates moved into Guide details (Template picker, Save as template, offer on a new recording). The Guide templates dialog stays as "Manage" (Settings and Guide details), and the Library still applies a template to many guides. Template export and import already existed.
- Redaction reminder before export: on by default, per-guide "don't remind me again", Settings toggle.
- Content tab presets, merged "Copy as text" tab, Markdown "Customise...". (A "More options" fold on the Document tab was tried and removed: only two items were left in it.)
- Duplicate names get (2), (3) on style import, style duplicate and template import.

Real-browser pass still to do: Chrome, Edge, Firefox, Word, Obsidian (Markdown zip), PDF and Word from a styled guide. Tag v1.3.0 after, matching what is submitted.

## 1.3.1 (only if testing finds something)

Fixes, wording and doc corrections from the testing pass. Add items below as they turn up.

-

## Later / ideas

- Does anyone use templates? Decide after real feedback whether the Manage dialog can shrink further.
- Is the style editor's five-tab layout too heavy? Revisit after user feedback.

- Synthesised narration for video. Local only: a small bundled speech engine as an optional download, producing real audio for the export. Browser speech can't be captured, and cloud voices (Edge Natural, Azure) are ruled out because guides hold internal process detail and the extension promises nothing leaves the browser. Your own recorded narration covers this for now.
- Illustrated getting-started guide and a short captioned video. Take the screenshots after the real-browser pass, together with the store screenshots.
- Tabs are neutral grey (Document / Video / Copy as text, and the tabs in Settings, Guide details and the style editor); settings toggles use the accent. Revisit an accent active tab only if people find tabs hard to read. A change belongs in `shared.css` (Daniel edits it) so IAM Toolkit matches.
- Runbook Recorder is the most advanced of the two extensions. Candidates to move from `editor.css` into `shared.css` later, then update IAM Toolkit: the `details.more` fold, the wide segmented buttons, the `[hidden]` overrides for flex elements.
- Desktop app for steps that happen outside the browser: decided against for now. Revisit if many runbook steps turn out to be outside the browser, probably with Tauri 2. Until then, screenshots from other apps come in by paste, drop or Add images.
