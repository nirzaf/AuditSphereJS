# Export the current approved statement files (17 December 2026)

This download reads only the current independently approved financial statement presentation. The underlying candidate is not an issued report. See the [review-to-recovery acceptance sequence](../../parity/handoff/replacement-witness.md). The server resolves the layout against the active revision and returns the exact retained PDF, DOCX or XLSX in its sealed composition. It verifies the relevant approval, identity, hash and bytes in fresh reads; a missing file, stale composition, unrelated layout or scope loss cannot silently fall back to another version.

An export is read-only. It does not create or queue a replacement render, issue an audit opinion, sign a file, grant client access, or relax the existing draft controls.

RUN_NATIVE_PRESENTATION_EXPORT_BROWSER=1 exercises the three exact downloads from a synthetic approved composition. The period fixture uses named, awaited phases to keep compiler flow graphs bounded and a dedicated test listener for downloads. The normal authorization, request limits and assertions still run. The direct fixture compares the bytes and SHA to the retained artefacts and checks scope and request protection.

This is bounded HTTP coverage on synthetic data. It does not certify a full replacement, enable a provider or deploy the API.
