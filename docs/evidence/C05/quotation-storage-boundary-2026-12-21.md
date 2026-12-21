# Quotation preview and storage bounds

21 December 2026, C05. The pinned [.NET quotation calculator](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/QuotationCalculator.cs#L70-L83) rounds each financial stage to cents. A local .NET SDK 11.0.100 run of its pure calculator confirmed the amounts below. This is a calculator comparison, not a full .NET API or database test.

| Base | Risk premium | Discount | Fee | AuditSphereJS storage |
| ---: | ---: | ---: | ---: | --- |
| 9,999,999,999,999.99 | 0.00 | 0.00 | 9,999,999,999,999.99 | Largest representable cent-rounded amount |
| 9,999,999,999,999.99 | 100,000,000,000.00 | 0.00 | 10,099,999,999,999.99 | Final fee is out of range |
| 19,999,999,999,999.98 | 0.00 | 9,999,999,999,999.99 | 9,999,999,999,999.99 | Stored subtotal is out of range despite the valid net fee |

The JS revision's subtotal, adjustments and fee, plus the proposal fee and opportunity expected fee, use PostgreSQL `numeric(19,6)`. Previously both out-of-range previews returned HTTP 200, but saving returned generic `quotation.conflict`. Both paths now reject an unrepresentable result as a descriptive `quotation.invalid` validation failure. The signed-in PostgreSQL regression checks that no quotation is written and neither prior fee changes. It also retains the valid boundary preview and the existing normal save and independent approval checks.

The calculation, existing precision, pricing policy, approval sequence and schema are unchanged. The guard reports the existing JS storage limit; it does not impose a new firm policy or assert that the original .NET database has the same limit.
