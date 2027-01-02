# Real-browser test checklist (2.0.0)

Automated tests run in headless Chrome only. Please check these in real Edge (and Firefox for the last group) before submitting.

## Recording other apps (Edge)
- [ ] Pop-up: set Other apps to Window, press Start recording. A small window opens with a Start button.
- [ ] Press Start. A floating control appears and stays on top of other windows (Document Picture-in-Picture).
- [ ] After a capture the floating control grows to show the picture (if Edge refuses the resize it stays small but still works). Click it where you clicked: a red ring appears and the step gets a marker in the editor. Undo shrinks it again. Try it on the ultrawide with two windows side by side.
- [ ] Editor: **Mark click** on an other-app step arms the mark tool and disappears once marked.
- [ ] Capture opens the window picker. Choose AD Users and Computers. A step is added with the window title.
- [ ] Capture again: the same window is reused without the picker. Different window... asks again.
- [ ] Wait 3 s: the countdown shows, and Cancel works.
- [ ] Undo last removes the newest step. The thumbnail matches the last capture.
- [ ] The control is not in the screenshots (try Screen mode too).
- [ ] The browser's sharing bar shows while a share is live. Stop sharing ends it.
- [ ] Closing the control window shows the red warning in the pop-up, and Reopen it works.
- [ ] Screen mode: share once, capture several times, Stop sharing.
- [ ] Other-app steps show the Other app chip. Steps with no text are flagged amber.
- [ ] Settings > Size of other-app captures: a 3440 px screen is saved at the chosen width.

## Editor (Edge)
- [ ] Ctrl+K opens the palette (check it is not taken by the browser). Try guide, step, Settings, Export rows.
- [ ] Crop a step, Crop other steps... applies it to ticked steps. Undo reverses it.
- [ ] Screenshot description saves and appears in a Word export (Properties > Alt text) and the Markdown export.
- [ ] Lock new black boxes and blurs: a new black box cannot be dragged until unlocked in Layers.
- [ ] Start from a template (empty screen and palette).
- [ ] Versions: save two, Compare any two.

## Shared folder (Edge)
- [ ] Settings > System: Publish button only appears with the switch on; Diagnostics copy/save work; Backup and Bulk settings still work from System.
- [ ] Publish preview shows New/Update/Unchanged; a file published from another profile is unticked with a 'Published by' note; replacing it works.
- [ ] Publish to a shared folder writes `_settings/styles` and `_settings/templates` into the folder you pick.
- [ ] On another profile or computer, Choose folder (Shared styles and templates) reads them. Shared items show under Shared styles and Shared templates; yours under My styles and My templates.
- [ ] Shared items are locked; Duplicate makes an editable copy.
- [ ] After restarting Edge, shared items still show. Refresh asks for folder access again.
- [ ] With the folder read-only in SharePoint or OneDrive, nothing tries to write to it.

## Run mode (Edge)
- [ ] Keys D, S, F, left arrow. Typing in the note does not trigger them. Ctrl+Enter marks done.
- [ ] Close the run half way, reopen, Resume it.
- [ ] Download record as HTML and as PDF. Open the PDF in Edge and Acrobat.

## Word, Obsidian, folders
- [ ] Open a Word export in real Word. Check images, callouts and alt text.
- [ ] Open a Markdown zip in Obsidian.
- [ ] Save to folder and a sync folder using the real folder picker.

## Firefox
- [ ] Load the Firefox zip as a temporary add-on. Record, edit and export a PDF.
- [ ] Other apps: the option should be disabled if Document PiP or getDisplayMedia is missing.
