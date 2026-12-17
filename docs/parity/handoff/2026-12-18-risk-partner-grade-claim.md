# Risk clearance Partner authority

The clearance command now requires an effective Engagement Partner grade and approver membership as well as the scoped clearance grant. Lifecycle reliance checks the grade at the decision date. A later grade change does not erase the historical decision.

The server build, focused PostgreSQL risk integration and affected checks passed. The test rejects an approver with a grant but no Partner grade and verifies independent clearance and current owner checks. No live release or professional approval occurred.
