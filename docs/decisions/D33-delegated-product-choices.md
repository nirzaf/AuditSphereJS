# D33: product choices left to the implementer

Date: 2026-12-24. The project owner asked the implementer to take the relevant decisions for the firm. These choices are
reversible. They are not an audit, legal or finance sign-off, and no Partner has reviewed them yet.

| Question | Choice | Why |
| :--- | :--- | :--- |
| The audit plan changes, or new facts appear, after the report is authorized but before it is delivered | The assigned Engagement Partner withdraws the report with a reason. The engagement goes back to fieldwork, and the plan, the manager's approval, the opinion and the signature are given again | ISA 560 asks the auditor to consider facts found after the report date and, if needed, to amend the report. Until delivery the firm still holds it. The earlier report stays on file |
| The report was already delivered | It cannot be withdrawn in the system | The client has it. What the firm must tell the client, and whether a new report is needed, is a professional decision |
| A client contact is added or changed | It stays a changed fact about the client, so the Partner accepts the client again before open audits continue | It is the source's rule. A contact can be the person who signs for the client |
| The firm has one Partner only | Nobody else may name the Engagement Partner. The firm needs a second Partner with a commercial right | Several other steps need a second Partner too, and an administrator has no business authority (R23-D08) |
| A difference of a millionth from rounding in a currency translation | It is still refused. Use a closing rate of at most four decimals with amounts of two decimals | AC-38 forbids absorbing a rounding difference in the reserve |
| A second way to send e-mail (SMTP) | None. E-mail leaves through Microsoft Graph or stays off | One route with a named sender, a checked permission and a record of each attempt. The firm already uses Microsoft 365 |
| Changes to the Microsoft 365 setup | Only while an operator has opened setup: the API then runs with a separate database login (`auditsphere_setup`). The everyday login cannot change the setup | A fault in everyday use then cannot move the firm's files to another library or tenant |
| Client portal without a valid session | It answers 401 | The person has to sign in first, whatever they asked for |
| Changing the firm's audit figures later | Partners and administrators change them in the settings centre ([guide](../guides/16-settings.md)), within the limits of the requirements. Looser values need a changed requirement first | The firm can adapt without a developer, and no setting can break the standard |
| What the firm must still fill in | A checklist on the same page names each item and its place | The project owner asked to fill these in themselves |
| Automatic fee invoice drafts | Off until a Partner switches them on in the application and names the finance manager. Finance still reviews, posts and sends | Two people stay responsible, and no operator is needed |

## Not decided here

These need a named person, a contract or a professional judgement: the signatures under R23-D01, the quality Partner, the
certificate provider, the place where client data is kept, the wording of reports, the first real group example (R23-D10)
and the five legal and firm checks in [the adoption record](R23-owner-adoption-2026-12-23.md).
