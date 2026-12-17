# Current unadjusted statement drilldown and contribution CSV (17 December 2026)

The read accepts one unambiguous current mapping for the engagement. The two statement sections expose their actual unadjusted amounts, source account codes and counts. Procedure coverage is unavailable, not zero. The existing mapping selector remains the way to disambiguate multiple eligible contexts.

The export requires the selected mapping and its reviewed basis revision. It covers every contributing account, including rows outside the current page and text filter. Each row pins the engagement, mapping, dataset and period and reconciles with the displayed line amount. The seventeen-column UTF-8 CSV uses fixed-six signed amounts, escaped text fields, an 8 MiB output limit and a response SHA-256. The server refreshes scope, generation and content before returning either projection.

RUN_NATIVE_STATEMENT_EXPORT_BROWSER=1 exercises the built statement view and download with authorized synthetic data. This output is not an adjusted or issued set of statements, a client release, or a workpaper evidence claim.

This is bounded HTTP coverage on synthetic data. It does not certify a full replacement, enable a provider or deploy the API.
