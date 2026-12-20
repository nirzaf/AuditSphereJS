# OPS-02 · Bounded receivables work

Integration maintainer, base `56687cc2`. Own the Practice receivables reader's ordered payment-terms scan and subtotal grouping and the AC-41 PostgreSQL regression. No contract, schema/permission, accounting semantics, provider, UI, planning or consolidation changes.

Use identical synthetic data before and after. Check the cutoff and one rejected or still-pending successor per invoice, signed amounts and unmodified historical rows. Local measurement is not staging throughput or acceptance.
