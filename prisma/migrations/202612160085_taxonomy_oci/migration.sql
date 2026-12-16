-- Keep OCI distinct from profit or loss in mapped equity schedules.
ALTER TABLE "TaxonomyLine"
  DROP CONSTRAINT taxonomy_line_section_check,
  ADD CONSTRAINT taxonomy_line_section_check CHECK ("statementSection" IN
    ('INCOME','EXPENSE','ASSETS','LIABILITIES','EQUITY','OCI'));
