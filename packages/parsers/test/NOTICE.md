# Notice for third-party test fixtures

Some files under `fixtures/html/` are saved copies of public web pages, kept byte for byte and used only as parser test input. Each was retrieved with `curl` on 2026-11-03. The text in each is the work of its authors and is used under the licence shown. Links to images and scripts inside the pages are left as saved; no image or script files are included.

| Fixture | Source | Licence and attribution |
|---|---|---|
| `wikipedia-lorenz-cipher.html` | https://en.wikipedia.org/wiki/Lorenz_cipher | CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). By Wikipedia contributors; see the page history for the authors. |
| `python-tutorial.html` | https://docs.python.org/3/tutorial/introduction.html | Python documentation, PSF licence (https://docs.python.org/3/license.html). Copyright Python Software Foundation. |
| `govuk-highway-code.html` | https://www.gov.uk/guidance/the-highway-code/introduction | Open Government Licence v3.0 (https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Contains public sector information licensed under the OGL v3.0, Crown copyright. |
| `mdn-blockquote.html` | https://developer.mozilla.org/en-US/docs/Web/HTML/Element/blockquote | CC BY-SA 2.5 for the text (https://creativecommons.org/licenses/by-sa/2.5/), by MDN contributors; code examples CC0. |
| `wikinews-ev-chargers.html` | https://en.wikinews.org/wiki/Monta_publishes_its_2025_EV_charger_ranking,_including_hardware_performance | CC BY 2.5 (https://creativecommons.org/licenses/by/2.5/), by Wikinews contributors. |
| `wikinews-main-page.html` | https://en.wikinews.org/wiki/Main_Page | CC BY 2.5, by Wikinews contributors. |
| `nasa-artemis-blog.html` | https://www.nasa.gov/blogs/missions/2026/10/23/nasa-shares-artemis-acceleration-plans-for-moon-missions/ | NASA-authored text; NASA content is not copyrighted unless it says otherwise (https://www.nasa.gov/nasa-brand-center/images-and-media/). Credited third-party media is not included. |
| `gutenberg-modest-proposal.html` | https://www.gutenberg.org/ebooks/1080 | A Modest Proposal by Jonathan Swift. Public domain in the USA. The Project Gutenberg licence text in the file is left in place. |

Every other file under `fixtures/` was written for this repository.

## DOCX fixtures

Every file under `fixtures/docx/` was made for this repository with LibreOffice 24.2.7.2 (MPL-2.0 tool; its output carries no licence of the tool). The text is original. `structure.docx`, `turkish.docx`, `cyrillic.docx`, `arabic-rtl.docx` and `hebrew-rtl.docx` were converted from small hand-written HTML pages with `soffice --headless --convert-to docx`; in `structure.docx` the picture link target was shortened to `pic.png` and no image file is included. `password-protected.docx` was written by LibreOffice through its API with a document password, so it is a real ECMA-376 encrypted package (an OLE compound file holding `EncryptedPackage`); its text is "Sealed" and a one-line sentence, and the password is not needed or kept. Hostile ZIP and XML cases are built in test code (`zip.ts`, `docx-builder.ts`), not stored as files.

## EPUB and ODT fixtures

Every file under `fixtures/epub/` and `fixtures/odt/` was made for this repository; the text is original and no third-party book is included.

- `fixtures/epub/sample.epub` is the 1,426-byte test book from Speeedy 1.x, written by hand (title "Test Book", one paragraph).
- `calibre-epub3.epub`, `calibre-epub2.epub` and `multilingual.epub` were made with Calibre 8.12 (`ebook-convert`, `--no-default-epub-cover`) from small hand-written HTML pages. `calibre-*` hold a three-chapter story about a lamp-keeper; `multilingual.epub` holds Turkish, Russian, Arabic and Hebrew sentences.
- `drm-aes-chapters.epub`, `font-obfuscation.epub` and `not-an-epub.zip` are synthetic, written by test code (`epub-builder.ts`, `zip.ts`). `drm-aes-chapters.epub` only imitates the shape of a DRM book: its `encryption.xml` names AES-128-CBC for the chapters and a `rights.xml` is present, but nothing in it is encrypted and no real DRM was obtained or removed. `font-obfuscation.epub` lists two dummy "font" files (plain text bytes) under the IDPF and Adobe font-obfuscation algorithms, which is not encryption of the text.
- `fixtures/odt/structure.odt`, `turkish.odt`, `cyrillic.odt`, `arabic-rtl.odt` and `hebrew-rtl.odt` were converted from small hand-written HTML pages with LibreOffice 24.2.7.2 (`soffice --headless --convert-to odt:writer8`). The embedded thumbnail is LibreOffice's rendering of the same text. In `structure.odt` the picture is a link to a file that is not included.
- `password-protected.odt` was written by LibreOffice through its API with a document password, so it is a real ODF encrypted package (every part except `mimetype` and the manifest is encrypted). Its text is "Sealed" and one sentence; the password is not needed or kept.

Hostile ZIP, XML and OPF cases are built in test code, not stored as files.

## RTF and DOC fixtures

Every file under `fixtures/rtf/` and `fixtures/doc/` was made for this repository; the text is original.

- `fixtures/rtf/lamp-structure.rtf`, `libreoffice-turkish.rtf`, `libreoffice-cyrillic.rtf`, `libreoffice-arabic.rtf` and `libreoffice-hebrew.rtf` were converted from small hand-written HTML pages with LibreOffice 24.2.7.2 (`soffice --headless --convert-to rtf`). `lamp-structure.rtf` holds headings, bold and italic runs, a link, bullet and numbered lists and a table.
- `fixtures/doc/` holds the same five pages converted with `soffice --headless --convert-to doc:"MS Word 97"`. LibreOffice writes only UTF-16 pieces, so these files do not cover the 8-bit pieces Word writes; those are covered by files built in test code (`doc-builder.ts`). A Word-made `.doc` with 8-bit Turkish text has not turned up, and its test is skipped.
- `fixtures/rtf/word-turkish-cp1254.rtf`, `word-russian-cp1251.rtf`, `unicode-uc0.rtf` and `unicode-uc1.rtf` were written by hand in the style of Word's RTF (`\ansicpg`, `\fcharset`, `\'hh` escapes and `\uN` with and without fallback characters). The `\'hh` bytes were produced by encoding the text with the matching Windows code page.

Hostile RTF and compound-file cases are built in test code (`doc-builder.ts`, inline strings), not stored as files.

## MOBI, AZW3 and FB2 fixtures

Every file under `fixtures/mobi/` and `fixtures/fb2/` was made for this repository; the text is original.

- `fixtures/mobi/calibre.mobi` (MOBI 6) and `calibre.azw3` (KF8) were made with Calibre 8.12 (`ebook-convert`) from a small hand-written HTML page with Turkish, Russian, Arabic and Hebrew sentences and two headings.
- `fixtures/mobi/drm-synthetic.mobi` is `calibre.mobi` with the encryption field of its first record set to 2. Nothing in it is encrypted and no real DRM was obtained or removed.
- `fixtures/fb2/*.fb2` were written by hand: a FictionBook 2.0 book with notes and a picture, a Windows-1251 book, and a book in the 2.2 namespace with an element prefix.

HUFF/CDIC compression, combined MOBI and KF8 files and hostile cases are built in test code (`mobi-builder.ts`), not stored as files.
