# STL Gallery

A local browser for STL and OpenSCAD models, with WebGL previews, a folder tree,
an SCAD editor and optional OpenSCAD generation. This repository contains only
the application, not a collection of third-party models.

## Run

Use Python 3.10 or newer. No Python packages or frontend build step are required.
On macOS, install OpenSCAD separately if you want to generate STL files from SCAD.

```sh
python3 server.py
```

Open <http://127.0.0.1:4173>. Stop the server with Control-C. You can also
double-click `start.command` in Finder to start it in Terminal.

By default, the app scans `~/Downloads`, `~/Documents` and
`~/Documents/3D Projects`. Choose different folders or a port explicitly:

```sh
python3 server.py --downloads "$HOME/Downloads" \
  --documents "$HOME/Documents" \
  --github-projects "$HOME/Models" --port 4174
```

The historical `GitHub` label means the configured projects directory; the app
does not connect to GitHub. Missing folders are skipped. A projects directory
nested under Documents is not scanned twice. Use `--openscad /path/to/openscad`
if the executable is not on PATH or in the standard macOS application location.

## File actions

- Browsing and previews read local model files.
- Saving in the SCAD editor overwrites the selected source after your action.
- Generate STL invokes your installed OpenSCAD and writes the generated model.
- Copy to GitHub copies files into `Misc/` under the configured projects folder.
- Move to Trash moves the selected original files to macOS Trash after confirmation.

The server accepts only loopback connections. Host/Origin checks and a per-process
request token protect file-changing requests from other web pages. Reload the
page after restarting the server. Do not expose it through a public proxy.

## Tests

```sh
python3 -m unittest discover -s tests -v
```

Tests use temporary model files, including checks that cross-origin, wrong-token,
malformed and oversized requests cannot change them.

## Publication

This is a source-only snapshot with independent Git history. Personal machine
paths, collected models, runtime files and private development notes are omitted.
See [COPYRIGHT.md](COPYRIGHT.md); no open-source license is granted at this time.
