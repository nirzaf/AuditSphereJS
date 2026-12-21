# Firm provision balance precision

The pinned original [EndOfServiceWorkspaceQuery](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/EndOfServiceWorkspaceQuery.cs#L72-L80) reads posted lines for the selected firm's provision account and subtracts debits from credits using .NET decimals. An independent .NET arithmetic check of the synthetic fixture and a PostgreSQL query both returned `108000000001500.000012`. This compares the arithmetic, not an execution of the original application.

The signed-in integration exercises a normal posted accrual, 13 independently reviewed manual adjustments, a posted reversal, and a separate unposted draft. On main `dfe53684`, the report returned `108000000001500.000010` for the same fixture. Netting the exact stored credit and debit totals in integer micro-units preserves the full six decimal places without changing which journals are included. The draft remains excluded and the manual adjustments remain separate from the accrual list.

This is a read-side precision correction. It changes no treatment, posting, approval, accrual amount, authorization, or provider settings. The deliberately high amounts are synthetic, not an actual provision or an accounting recommendation.
