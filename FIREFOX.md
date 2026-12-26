# Firefox Add-ons (AMO) submission: Runbook Recorder

Package: `runbook-recorder-1.2.0-firefox.zip`, built with `python3 tools/build-firefox.py`.
Only `manifest.json` differs from the Chrome/Edge package (event-page background, Gecko id, minimum version, `data_collection_permissions: none`).

## Name
Runbook Recorder

## Add-on URL
runbook-recorder

## Summary (max 250 characters)
Turn any process you click through into a clean step-by-step guide with screenshots, then edit, annotate, redact and share it. Everything stays in your browser.

## Description
Runbook Recorder turns any process you click through into a clean step-by-step guide, in one editor inside your browser. Recordings stay in your browser and nothing is uploaded.

RECORD
• A screenshot at every click, with an automatic description of what you clicked, typed or selected. Double clicks count as one step
• Manual screenshots and whole-page (scrolling) capture with keyboard shortcuts
• Mask parts of the page with black before they are captured, so sensitive values never reach a screenshot
• Optional voice narration while you record, saved with the step
• Optionally adds a step each time a new page loads while you record (off by default)
• Works inside embedded frames as well as the main page

EDIT
• Reorder steps by drag and drop, group them into sections, merge guides
• Annotate with boxes, ellipses, arrows, lines, text and a highlighter
• Redact with black boxes, blur or crop. Redaction is always manual, so you stay in control of what is hidden
• Crop to the area around a click, manually or automatically for new recordings
• Markdown step text, callouts, undo and redo

EXPORT
• PDF, Word, a single web page, Markdown with images (standard, Obsidian or docs-site flavour), a slideshow video or a GIF. Long callouts get their own slide in videos and GIFs, so nothing is cut off
• ServiceNow and Microsoft Loop / Copilot-ready text
• Preview the guide before you download it, and check each file's size first
• Copy the guide as Markdown, or with its screenshots to paste into Confluence, Word or Loop
• Choose an image size, and leave page addresses out of every export if you prefer
• Document styles for PDF, Word and web exports: font, colours, header and footer with page numbers, logo, cover page, contents list and watermark, with a live preview. Share a style with your team as a file
• SOP-ready details: Document ID, approver, effective date, revision history, Purpose, Scope, Roles and responsibilities, Prerequisites, Notes and References. Choose which sections each style shows
• Guide templates fill in a new guide's owner, purpose, roles, prerequisites and more in one step
• Save one recording as an editable file that a colleague can import and keep working on
• Everything downloads through your browser's normal download flow

FEATURES
• Recordings list with search (Ctrl+K / ⌘K) and a step outline for long guides
• Light, dark or system theme with a choice of accent and section colours (save your own named pairs); collapsible sidebar
• Press ? in the editor for a card of keyboard shortcuts, shown for Windows, Linux or Mac
• Typed text is never recorded: the recorder does not read what you type into fields
• Shortcuts, changeable in Add-ons Manager > Manage Extension Shortcuts: Alt+Shift+R start/stop, Alt+Shift+S capture a step, Alt+Shift+F capture the full page, Alt+Shift+Z delete the last step
• No account, no analytics, no ads, no network requests, no passwords or credentials stored

WHY IT NEEDS ACCESS TO ALL SITES
Runbook Recorder has to see your clicks on whichever sites a process spans. It only records while you've started a recording, and by default only in the tab you started in; it does nothing on a page otherwise. It sends no page content anywhere.

Not affiliated with or endorsed by ServiceNow, Microsoft or Obsidian. Product names are used only to describe where guides can be exported.

## This add-on is experimental
No.

## This add-on requires payment, non-free services or software, or additional hardware
No.

## Firefox categories (up to 2)
Other; Web Development

## Firefox for Android categories
None. This version is desktop only (no `gecko_android` entry in the manifest), so leave this blank.

## Support email and support website
- Email: danielsilverdev@gmail.com
- Website: https://github.com/dsilver87/Runbook-Recorder/issues

## License
MIT License (select "MIT License" in AMO). The `LICENSE` file is in the repository and in the package.

## Privacy policy
Tick "This add-on has a privacy policy". Nothing leaves the browser in the Firefox version, but the policy is accurate and harmless to include.
URL: https://github.com/dsilver87/Runbook-Recorder/blob/main/PRIVACY.md

## Notes for reviewers
Runbook Recorder records a user's clicks as step-by-step guides with screenshots. It is plain JavaScript, HTML and CSS: there is no build step, bundler, minification or transpiling, so no source upload is needed. The package is the repository's files with only `manifest.json` changed (script `tools/build-firefox.py`).

How to test: install, click the toolbar button, press Start recording, click around any page, then press "Stop & edit". The editor opens in a tab with each click as a step with a screenshot. Try Annotate, black box / blur, drag to reorder, and Export > Markdown + images (.zip).

Permissions:
- `<all_urls>` (host permission and content script): the recorder must observe clicks on whichever sites the user records. The content script's handlers return immediately unless the user has started a recording. Screenshots use `tabs.captureVisibleTab`.
- `scripting`: re-injects the content script into open tabs after install, and runs the whole-page capture on the active tab.
- `storage` and `unlimitedStorage`: recordings and settings stay in the browser (IndexedDB and `storage.local`). Screenshots make recordings large.

Data: no network requests, no remote code, no analytics. `data_collection_permissions` is `none`. The microphone is used only if the user starts a narration; the audio is stored locally. Speech-to-text (dictation and transcription) is not available in Firefox and is feature-detected off.

The add-on never assigns `innerHTML`. Its fixed SVG icons are parsed with `DOMParser` and inserted as DOM nodes, and user-supplied text is added as DOM text nodes, not HTML.

Features unavailable in Firefox and hidden automatically: Save to a folder (File System Access API), dictation and transcription (Web Speech API).
