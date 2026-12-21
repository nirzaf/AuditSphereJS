# Unbilled-time subtotal precision

The original [FirmUnbilledTimeQuery groups and sums the retained six-place standard charge-out values](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/FirmUnbilledTimeQuery.cs#L346-L371). A local .NET decimal calculation of the same synthetic values and a separate PostgreSQL numeric sum returned the same result. This comparison does not execute the original application.

In the signed-in finance integration, 120 assigned, retained one-hour time entries at QAR `900000000000.000001` produce an exact subtotal of QAR `108000000000000.000120`. The prior API at `094bf94b` returned exact individual rows on the first and last pages but reported QAR `108000000000000.000110` for the full selection. The corrected accumulator sums the six-place charge-out values in integer micro-units before presenting the existing subtotal string. Both pages report the same precise full subtotal; amounts with missing capture remain unavailable, not zero.

No row calculation, fee basis, source reservation, access, posting, or offboarding behavior changed. The deliberately high synthetic values exercise precision and are not actual fees or an operational performance claim.
