# Chrome Web Store listing: Runbook Recorder

## Name
Runbook Recorder

## Summary (max 132 characters, same as manifest description)
Turn any process you click through into a clean step-by-step guide with screenshots, then edit, annotate, redact and share it.

## Category
Productivity

## Detailed description
Runbook Recorder turns any process you click through into a clean step-by-step guide, in one editor inside your browser. Recordings stay in your browser. Nothing is uploaded unless you turn on speech transcription.

RECORD
• A screenshot at every click, with an automatic description of what you clicked, selected or which field you used. Double clicks count as one step
• Manual screenshots and whole-page (scrolling) capture with keyboard shortcuts
• Mask parts of the page with black before they are captured, so sensitive values never reach a screenshot
• Optional narration while you record, with an editable transcript
• Records just the tab you started in by default, or all tabs and windows if the process spans several
• Optionally adds a step each time a new page loads while you record (off by default)
• Works inside embedded frames as well as the main page
• Optionally add steps from apps outside the browser while you record: pick a window, or share your screen once, and press Capture in a small floating control. You choose every window; nothing is captured in the background

EDIT
• Reorder steps by drag and drop, group them into sections, merge guides
• Bring in screenshots from outside the browser: drop files, paste (Ctrl/Cmd+V) or replace a step's image. Imports are ordered by time taken, with Undo
• Annotate with boxes, ellipses, arrows, lines, text and a highlighter
• Redact with black boxes, blur or crop. Redaction is always manual, so you stay in control of what is hidden
• Crop to the area around a click, manually or automatically for new recordings
• Markdown step text, callouts, undo and redo
• Command palette (Ctrl/Cmd+K): jump to any guide, step, setting or action
• Shared steps you reuse across guides, saved versions you can compare and restore, and starter templates
• Run a guide step by step with keyboard shortcuts, resume a stopped run, and keep the record as HTML or PDF

EXPORT
• PDF, Word, a single web page, Markdown with images (standard, Obsidian or docs-site flavour), a slideshow video or a GIF. Long callouts get their own slide in videos and GIFs, so nothing is cut off
• ServiceNow and Microsoft Loop / Copilot-ready text
• Save straight to a folder on your computer
• Preview the guide as a web page or in print layout (real PDF pages) before you download it, and check each file's size first
• Copy the guide as Markdown, or with its screenshots to paste into Confluence, Word or Loop
• Choose an image size, and leave page addresses out of every export if you prefer
• Document styles for PDF, Word and web exports: font, colours, header and footer with page numbers, logo, cover page, contents list and watermark, with a live preview. Share a style with your team as a file
• SOP-ready details: Document ID, approver, effective date, revision history, Purpose, Scope, Roles and responsibilities, Prerequisites, Notes and References. Choose which sections each style shows
• Guide templates fill in a new guide's owner, purpose, roles, prerequisites and more in one step
• Browse every guide in a Library with folders, search, filters and bulk export to one zip
• Export interactive step-by-step walkthroughs and tick-off checklists, with review reminders and fill-in placeholders
• Save one recording as an editable file that a colleague can import and keep working on

FEATURES
• Guide switcher with search (Ctrl+K / ⌘K), stars and a Trash you can restore from, plus a step outline for long guides
• Light, dark or system theme with a choice of accent and section colours (save your own named pairs); collapsible sidebar
• Press ? in the editor for a card of keyboard shortcuts, shown for Windows, Linux or Mac
• Typed text is never recorded: the recorder does not read what you type into fields
• Shortcuts, changeable at chrome://extensions/shortcuts: Alt+Shift+R start/stop, Alt+Shift+S capture a step, Alt+Shift+F capture the full page, Alt+Shift+Z delete the last step
• No account, no analytics, no ads, no passwords or credentials stored
• The only data that leaves your browser is audio for speech transcription, and only if you turn it on. It uses your browser's own speech service

WHY IT NEEDS ACCESS TO ALL SITES
Runbook Recorder has to see your clicks on whichever sites a process spans. It only records while you've started a recording, and by default only in the tab you started in; it does nothing on a page otherwise. It sends no page content anywhere.

Not affiliated with or endorsed by ServiceNow, Microsoft or Obsidian. Product names are used only to describe where guides can be exported.

## Single purpose
Record the steps of a process that the user performs in the browser, as screenshots with descriptions, so the user can edit them and export a step-by-step guide.

## Permission justifications
- **storage**: Saves the user's settings and the current recording state locally.
- **unlimitedStorage**: Recordings contain full-size screenshots and optional narration audio, which exceed the default storage quota. They are kept only on the user's device.
- **scripting**: Injects the recorder into tabs that were already open when recording starts, so the user does not have to reload them.
- **Host permissions (<all_urls>) and the content script**: The extension has to work on whatever site the user is documenting, so it cannot be limited to a fixed list of sites. The content script runs in all frames to notice clicks (to place the click highlight and describe the clicked control) while recording, and the host permission lets the extension capture a screenshot of the visible tab. The script does not read form field values, and it sends nothing off the device.
- **Remote code**: None. All code is packaged in the extension.

## Privacy practices tab
- Single purpose: as above.
- Data collected: none is transmitted to the developer. Screenshots, text and audio the user creates stay on the device. (If asked: website content and audio are handled locally; the user may enable the browser's speech service, which is the browser's feature.)
- Certifications: data is not sold, not used for unrelated purposes, not used for creditworthiness or lending.
- Privacy policy URL: https://github.com/dsilver87/Runbook-Recorder/blob/main/PRIVACY.md

## Notes for reviewers
Other apps: in the pop-up, set Other apps to Window or Screen, then Start recording. A small window opens; press Start, then Capture. The browser's own window or screen picker appears each time (getDisplayMedia). No extra permission is used and nothing is captured without that picker.

Open the extension icon, press Start recording, click around on any web page, then press Stop & edit. The editor opens with the recorded steps. Export / Save at the top right opens Preview & export, with every export format.

## Assets needed
- Icon 128x128: icons/icon128.png (included)
- Screenshots 1280x800 (Chrome allows five): store/screenshot-1-editor (light), 2-annotate (dark), 3-export (light), 7-style-editor (dark), 8-sop-details (light). Spares for AMO or later: 4-video, 5-dark, 6-library-cards, 6-library-table
- Small promo tile 440x280: store/promo-small.png
- Marquee promo tile 1400x560: store/promo-marquee.png
