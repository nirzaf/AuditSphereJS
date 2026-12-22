# Technical Library highlights the matching text

The pinned source [TechnicalLibraryService](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/FirmOperationsServices.cs#L141-L147) centers its excerpt on the first match, compares case insensitive text, and keeps the original UTF-16 offsets. Processing each half of a supplementary Unicode character separately caused AuditSphereJS to fall back to the start of the document even when the search returned a match later in the content.

The signed-in synthetic regression uses a lowercase Deseret character to find the uppercase form 170 UTF-16 units into a published note. The snippet retains that original character and exact source-shaped context. The case mapping keeps each code point's UTF-16 length, so excerpts still use the original offsets and a small context window. The existing non-expanding sharp S case stays intact.

The PostgreSQL search, published-version and audience filters, search ranking and source text are unchanged. This is local Technical Library evidence and does not verify tenant-backed catalogue reuse or external acceptance.
