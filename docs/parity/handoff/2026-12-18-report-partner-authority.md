# Scoped Partner authority for report authorization

Source: [the report authority check, before and after taking the engagement lock](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Completion/AuditDeliverableService.cs#L557-L571) and [the internal Partner role plus the assignment on this exact engagement](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Completion/AuditDeliverableService.cs#L1308-L1320).

The unchanged lifecycle command requires an active scoped APPROVER membership, permission to run the command, and an effective Engagement Partner grade and matching assignment. Both preview and execution refuse missing actor, mismatched or revoked assignments. The scoped Partner reaches the separate opinion and version-bound image approval gates; role evidence does not satisfy either gate.

The disposable lifecycle test starts from a synthetic state edge solely to check authority, not to imply readiness reached through a real audit. It checks the wrong engagement assignment, an exact staffing assignment and subsequent revocation, and no report transition or receipt. No opinion or release is created, no signature or external provider is used, and no Records/archive behavior or HTTP-operation credit is changed.
