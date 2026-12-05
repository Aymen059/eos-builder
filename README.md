# EOS Builder

Turns datacenter ticket data into end-of-shift (EOS) report rows you can paste straight into a spreadsheet.

**Live app:** https://aymen059.github.io/eos-builder/

## Privacy

Everything runs in your browser. Ticket data, CSV files and screenshots are never uploaded or sent to any server or API. The OCR engine and its language data are part of this repo and load from the same site, so no third-party services are involved.

Your settings and learned fault codes are kept in your browser's local storage only. Use **Forget** to clear the learned codes.

## How to use

1. Enter your alias at the top (once; it's remembered). Set **Notes** and a **Default Work Site**.
2. Add tickets, in any of these ways:
   - **CSV:** drag and drop the "Export to CSV" file, or click *choose a file*.
   - **Excel rows:** copy rows including the header row, then press Ctrl/Cmd+V on the page.
   - **Screenshot:** paste a screenshot of the ticket grid (Ctrl/Cmd+V) or drop an image file.
   Each import adds to the table; duplicate IDs are skipped.
3. Check the table. Every cell is editable. **Bold** cells need a look: an ID that isn't 11 digits starting with 10, a fault code that isn't 5–6 digits, a description cut off with "...", or a Work Site taken from your default because the data had none.
4. Click **Copy rows** and paste into the EOS sheet (tab-separated, no header).

Other features:
- **Undo / Redo:** buttons, or Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (or Ctrl+Y).
- **New report** empties the table (undoable).
- **Learned fault codes:** each CSV import remembers fault code → description pairs, and screenshots use them instead of the OCR text.
- **OCR debug view:** press Ctrl+Shift+D (or add `#debug` to the URL) to see every OCR line and why it was kept or skipped.

Columns read from CSV / Excel (exact header names): `Id`, `Fault Description`, `Fault Code`, `Datacenter Code` (site; falls back to `Groups`). All other columns are ignored. `.xlsx` files aren't supported; use Export to CSV.

## Run locally

No build step or install needed. Serve the folder (screenshot OCR needs http, not `file://`):

```bash
python3 -m http.server 8765
```

Then open http://localhost:8765.

## Tests

Requires Node.js 18 or newer. No dependencies.

```bash
npm test
```

The tests use only the fake files in `sample-data/`. Never commit real ticket data: `.gitignore` blocks `*.csv`, `*.png`, `*.jpg` and `*.xlsx` outside `sample-data/`.

## Project layout

| Path | What it is |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The app |
| `parser.js` | CSV / tab-separated table parsing (shared with the tests) |
| `lib/` | PapaParse and Tesseract.js (with English OCR data), MIT / Apache-2.0 licensed |
| `sample-data/` | Fake data for trying the app and for tests |
| `tests/` | Automated tests (`npm test`) |

Unofficial tool.
