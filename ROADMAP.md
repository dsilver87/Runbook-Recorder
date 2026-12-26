# Roadmap

Working list for upcoming releases. Not shipped in the extension zips.

## 1.2.0 (feature-locked, in testing)

Real-browser pass: Chrome, Edge, Firefox, Word, Obsidian (Markdown zip), PDF and Word from a styled guide. Tag v1.2.0 after, matching what is submitted.

## 1.2.1 (only if testing finds something)

Fixes, wording and doc corrections from the 1.2.0 testing pass. Add items below as they turn up.

-

## 1.3.0

### Templates move into Guide details
- Remove the separate "Guide templates" dialog.
- Guide details gets a row at the top: `Template: [None v]  [Save as template...]`.
- Picking a template fills empty fields only. If any filled fields would change, confirm first ("Replace N filled fields?").
- "Save as template" asks for a name and an "Include revision rows" tick. Saves the same fields as now (`TPL_KEYS`). Never saves Document ID, Effective date or Last reviewed.
- Offer a template when a new guide is created (after a recording stops): "Apply template: [None v]".
- Manage (rename, delete) moves to Settings as a small list. No full edit form; to change a template, edit a guide and save over it.
- Storage and `TPL_KEYS` are unchanged, so existing templates carry over.
- Rework t270 and related template tests. Update the guide, README, changelog and store text.

### Collapse rarely used export options
- Put the less common Document tab options under "More options" so the default panel is short.
- Decide which options stay visible after watching real users do a first export.

### Simplify the interface
- **Style editor, Content tab:** add quick presets above the placement list (all on the cover / all at the start of the guide / hide all). Keep the per-row dropdowns for fine-tuning.
- **Export tabs:** merge ServiceNow/Loop and Copilot into one "Copy as text" tab with a format choice (tab bar goes from four to three).
- **Markdown options:** show only the "Markdown for" preset by default. Move image style, callouts and front matter behind "Customise...".
- **Watermark:** remove the per-guide override (`#expWm`, `wmMode`/`wmText`) and keep the watermark in the style only. Keep old guides working: ignore stored `wmMode`/`wmText` rather than erroring. Update t271, the guide, README and changelog.

### Style import: duplicate names
- Importing a style whose name already exists adds a suffix: "Northwind SOP (2)", then "(3)" and so on, instead of a second copy with the same name.
- Apply the same rule to Duplicate and to guide-template names if they can clash.

### Open questions
- Does anyone use templates? Decide after real feedback whether the rework is worth it.
- Is the style editor's five-tab layout too heavy? Revisit after user feedback.

## Later / ideas

-
