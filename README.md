# squid-pdf

Fix the text in a PDF, and know before you save whether it will look the same.

- **Edits in place.** Change a word; the line stays where it stood.
- **Fidelity first.** Each edit tells you up front if it keeps the font, swaps in a close match, or won't fit.
- **Plain warnings.** "no é in this font", not an error code.
- **Checked redaction.** The output is re-read to prove the words are gone.
- **Self-hostable.** FastAPI and React, AGPL.

Not for reflowing paragraphs, scanned pages or XFA forms.

## Quick start

Needs [uv](https://docs.astral.sh/uv/) and Node 22.

```sh
git clone https://github.com/kevinvle1997/squid-pdf.git && cd squid-pdf

uv run uvicorn squidpdf.api.app:create_app --factory   # API on :8000
cd react && npm ci && npm run dev                      # app on :5173 (second terminal)
```

## CLI

```sh
uv run squidpdf fixture sample.pdf                  # a sample to try
uv run squidpdf spans   sample.pdf                  # what can be edited
uv run squidpdf check   sample.pdf <id> "new text"  # would it fit?
uv run squidpdf edit    sample.pdf <id> "new text" -o out.pdf
```

`uv run squidpdf --help` lists the rest.

## Test

```sh
uv run pytest -n auto
cd react && npm test
```

Or in Docker: `docker build --target test -t squidpdf-test . && docker run --rm squidpdf-test`

## Licence

[AGPL-3.0](LICENSE). Self-host it freely.
