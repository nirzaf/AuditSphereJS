# A dated certification source is required for a new review

The [pinned original review command](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/ResourcePlanningService.CertificationReviews.cs#L87-L95) treats the .NET default timestamp as missing, separately from future dates and expired certifications. The JS review command now makes the same distinction when deciding on a retained record. It neither edits the source record nor reopens or reclassifies old decisions.

The existing resource-planning integration ran on base
`a32f221c6f37a24b0b39db8ae8a6e432a643e202` using disposable PostgreSQL.
A signed-in independent Administrator received the existing validation
response for a synthetic certification with no meaningful retained recording
date. The source remained unchanged and no review or request record was
written. The same Administrator still independently verified a dated
certification and replayed that exact review through the normal API;
the original revision, evidence and current applicability were retained.
Planner read and scope checks still ran.

The complete local API fixture passed in 12.12 seconds. This is a business
validation and persistence check against the source rule, not professional
qualification evidence or a comparison with a deployed .NET system. No
review authority, roles, settings, UI, schema, or formal acceptance count
changed.
