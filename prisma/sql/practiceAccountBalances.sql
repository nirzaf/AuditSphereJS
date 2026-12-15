-- Posted debit, credit and balance per practice account, as exact decimal text.
-- @param {String} $1:firmId
SELECT a.id AS "accountId", a.code, a.name, a.kind,
  coalesce(sum(l.debit), 0)::text AS debit, coalesce(sum(l.credit), 0)::text AS credit, coalesce(sum(l.debit - l.credit), 0)::text AS balance
FROM "PracticeAccount" a
LEFT JOIN ("PracticeJournalLine" l JOIN "PracticeJournal" j ON j.id = l."journalId" AND j.status = 'POSTED') ON l."accountId" = a.id
WHERE a."firmId" = $1::uuid
GROUP BY a.id ORDER BY a.code
