<p align="center">
  <img src="pagewright/static/mark.svg" alt="Pagewright logo" width="96">
</p>

<h1 align="center">Pagewright</h1>

<p align="center">A PDF editor that runs on your own computer, in the browser.<br>No page, file size or hourly caps, and nothing is uploaded anywhere.</p>

## Set it up

You need [Python](https://www.python.org/downloads/) 3.10 or later and [Git](https://git-scm.com/downloads). The first install downloads about 100 MB, so it can take a few minutes.

### Windows

Get the code:

```powershell
git clone https://github.com/Jayveersinh-Raj/pagewright.git
cd pagewright
```

Then double-click `start.bat` in that folder. It installs what is needed the first time, and starts the app. To do the same by hand:

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python run.py
```

### macOS and Linux

Not tested yet. New text uses the PDF standard fonts when the Windows ones are missing, so it may look slightly different once saved.

```bash
git clone https://github.com/Jayveersinh-Raj/pagewright.git
cd pagewright
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python run.py
```

### Using it

The app opens at http://localhost:8765. Press Ctrl+C in its window to stop it.

| To do this | Run |
| --- | --- |
| Start it again later | `.\start.bat`, or `.venv\Scripts\python run.py` |
| Use another port | `.venv\Scripts\python run.py 9000` |
| Start without opening the browser | `.venv\Scripts\python run.py --no-browser` |
| Get the latest version | `git pull`, then `.venv\Scripts\python -m pip install -r requirements.txt` |

There are no keys or settings to configure. If you ever add a `.env` file, Git ignores it.

## What it does

| Tool | Use |
| --- | --- |
| Select | Drag any text, image, line or shape to move it, including what was already in the PDF. Double-click text to edit it. |
| Text | Click existing text to rewrite it, or an empty spot to add some. Find and replace works across the whole document. |
| Image | Add images. Click one already in the PDF to move, resize, replace or delete it. |
| Sign | Type, draw or upload a signature. |
| Forms | Fill fields, add ticks and crosses, create new fields, and move, rename or delete existing ones. |
| Link | Add or change links to websites or other pages. |
| Cover | Hide an area and, by default, delete what is underneath. |
| Mark up, Draw, Shapes, Comment | Highlight, underline, strike out, freehand, rectangles, ellipses, lines, arrows and notes. |
| Pages panel | Reorder by dragging, rotate, duplicate, delete, add blank pages or pages from another PDF. |

Hover over a tool to see its shortcut key. Ctrl+S saves, Ctrl+Z undoes, Ctrl+F opens find and replace.

## Good to know

- Edited text is removed from the file, not painted over. It keeps the document's own font when that font contains every letter you typed; otherwise the closest system font is used.
- Text is edited one line at a time, and it does not reflow into the next line. A line that mixes styles is edited in separate pieces.
- Some programs save words as drawn shapes instead of text. Those can be moved, resized and recoloured. To change the words, select them and choose **Replace with text**, then type them again.
- Text in scanned pages is a picture, so it cannot be edited as text. Cover it and type over it.
- Sideways text can be covered but not edited in place.
- Saving always downloads a new file. The original is never changed.
- Working copies are kept in `.data` and removed at startup once they are 48 hours old.
- Editing a digitally signed PDF invalidates its signature.

## Code

- `pagewright/pdf_ops.py`: reading, rendering and writing PDFs
- `pagewright/fonts.py`: system fonts and reuse of fonts embedded in a PDF
- `pagewright/server.py`: the local web server
- `pagewright/static/`: the interface, plain JavaScript with no build step

Run the tests:

```powershell
.venv\Scripts\python -m unittest discover tests
```

## Logo and licences

The logo and icons were drawn from scratch for this project and use no third-party artwork.

PyMuPDF, which does the PDF work, is licensed under the AGPL. That is fine for personal use, but offering this to others as a closed-source product or service needs a commercial licence from Artifex.
