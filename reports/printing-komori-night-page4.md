# Printing page 4: Komori GL-37, Night, 29/08/026

Source: `fixtures/pdf-extraction/printing-komori-night-page4.png`, rendered from physical page 4 of `printing.pdf`. Expected data: `fixtures/pdf-extraction/printing-komori-night-2026-08-29.expected.json`.

| Fix | Page-specific test | Result |
| --- | --- | --- |
| Separate top-crop header pass | Fixture applies the observed header to page 4 rows; checks raw text, machine, shift, date and blank printed page box | Passed in `tests/printing-komori-night.test.mjs`; live model transcription **unverified** |
| Machine aliases | Komori GL-37, CL-37, GL37 and Komori 37 resolve to ERP GL-37 | Passed with fixture ERP machine; exact handwritten G/C letter **unverified** |
| Year repair | `026`, `26`, `'26` suggest `2026-08-29`; invalid dates rejected; confirmation flag and submission failure record checked | Passed; live ERP validator response **unverified** |
| Job No and Set No | Section A Job No 954 wins over Set 125; child “1 set” does not create Set No 1; party/reference differences are warnings | Passed; exact ERP Job Cards for all five rows **unverified** |
| Row linking | A/1, B/2, C/3, D/4, D/5 have distinct file/page/section/number IDs; note and crew list excluded | Passed against the page fixture; full model extraction **unverified** |
| Preview | Five row fractions select five distinct highlight positions, even with distracting OCR text | Passed in locator test; browser scroll/highlight on a real imported queue item **unverified** |
| Right column | Rows 1–3 are 1A, row 4 is 3B, row 5 is 3A | Passed against the visual fixture; model OCR **unverified** |

ERP date rejection originates in `src/lib/pdf-save.js` at `saveApprovedEntry`, after `erpRequest("POST", "/api/schedule/completions", payload)`. A non-2xx response records `submissionError.payload`, `submissionError.validatorReason`, HTTP code and the code path in the entry. The UI receives an error containing the exact submitted `workDate` and validator reason.
