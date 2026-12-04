# Chrome Web Store listing: Runbook Recorder

## Name
Runbook Recorder

## Summary (max 132 characters, same as manifest description)
Record clicks as step-by-step guides with screenshots. Edit, redact and export to Markdown, PDF, Word, HTML, video or ServiceNow.

## Category
Productivity

## Detailed description
Turn any process you click through into a clean step-by-step guide, in minutes.

Start recording, do the task as normal, and Runbook Recorder captures a screenshot at every click with a short description of what you clicked. When you stop, edit the guide right in the extension and export it wherever it needs to go.

RECORD
- Automatic steps with a screenshot at each click, plus manual screenshot and whole-page (scrolling) capture with keyboard shortcuts
- Optional narration while you record, with an editable transcript
- Works inside embedded frames as well as the main page

EDIT
- Reorder steps by drag and drop, group them into sections, merge guides
- Annotate with boxes, ellipses, arrows, lines, text and a highlighter
- Black box, blur and crop to redact sensitive details (redaction is always manual, so you stay in control)
- Markdown step text, callouts, undo and redo

EXPORT
- Markdown (Obsidian or standard), PDF, Word, a single web page, or a slideshow video
- ServiceNow / Microsoft Loop and Copilot-ready text
- Save straight to a folder on your computer

PRIVATE BY DESIGN
- Recordings are stored only in your browser. Nothing is uploaded, and there are no accounts, analytics or ads
- No passwords or credentials are stored
- The only data that leaves your browser is audio for speech transcription, and only if you turn that on (it uses your browser's own speech service)

Keyboard shortcuts (changeable at chrome://extensions/shortcuts): Alt+Shift+R start/stop, Alt+Shift+S capture a step, Alt+Shift+F capture the full page, Alt+Shift+Z delete the last step.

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
Open the extension icon, press Start recording, click around on any web page, then press Stop & edit. The editor opens with the recorded steps. Export / Save at the top right has the export formats.

## Assets needed
- Icon 128x128: icons/icon128.png (included)
- Screenshots 1280x800: store/screenshot-1..5 (included)
- Small promo tile 440x280: store/promo-small.png
- Marquee promo tile 1400x560: store/promo-marquee.png
