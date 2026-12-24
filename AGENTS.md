# Pebble Lantern

Browser app that reads scanned Nepali documents and produces an English translation as Word or PDF. Recognition runs in a Web Worker on the user's device. Pushing to `main` deploys to GitHub Pages.

## Commands

    npm ci
    npm run assets:setup   # models and ONNX Runtime into public/; OCR fails without this
    npm run dev
    npm run check          # tests, typecheck, build

## Where things are

- `src/App.tsx`: document state, scanning, translation, exports, and the screen layout.
- `src/components/ui.tsx`: Button, IconButton, Segmented, Checkbox, Dialog. Use these before writing a new control.
- `src/components/`: `FileList` (open files), `ScanCanvas` (scan and text outlines), `OutputTabs`, `FieldEditor`, `TablePreview`, `CertificatePreview` (the English document), two dialogs.
- `src/index.css`: colour and type tokens, the `.workspace` grid, print rules.
- `src/lib/`: OCR, parsing, translation and export logic. No UI here. `pageRender` draws and enlarges a page, `splitCards` gives each person in a file of cards their own document (`cardSides` tells front from back), `docParsers` and `cardLabels` fill fields, `landPapers` finds the values of land certificates and tax receipts by layout, `fieldMerge` joins the pages of a card, `fieldDoubts` finds the fields to check, `nepaliLegalGlossary` holds phrases used anywhere, `tableTerms` holds words translated only as whole table cells.

## Interface rules

- No box shadows, emoji, gradients, or live/status badges. `designRules.test.ts` checks these.
- No taglines, helper text or secondary labels. If a screen needs them to make sense, fix the layout.
- Use the colour tokens in `index.css`, not hex values. `marker` is only for the source of the focused field.
- Sentence case. A button says what it does and keeps that name everywhere.
- Check changes at 1440, 1100 and 390 px wide. Phones show one pane at a time.

## Constraints

- Documents are private. Text leaves the device only when the user turns on the translation service in Settings. Never commit real documents; use invented ones in tests.
- `CertificatePreview.tsx` holds both the on-screen document and the Word HTML. Change them together.
- Printing uses the page itself. Every scrolling ancestor of the document needs `print-flow`, or print stops after one page.
- `\b` and `\D` misbehave next to Devanagari: use `(?![\u0900-\u0963])` and `[^०-९0-9]`.
- A document can be part of a file (`parts` in `App.tsx`): page numbers count its parts, so render through `renderPage` with the whole document, never `doc.file` alone.
- Heavy modules load lazily; `bundleBudget.test.ts` caps the entry chunk.
