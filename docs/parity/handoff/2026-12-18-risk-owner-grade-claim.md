# Risk owner grade verification

The legacy risk assignment endpoint now checks the owner's effective scoped staffing grade just as the reviewed audit-plan path does. A caller cannot submit a higher rank than the owner holds. Self-assignment remains denied.

The server build, focused PostgreSQL risk integration and 523 affected unit tests passed. The fixture covers missing and mismatched grades before assigning an eligible owner. No deployment or external decision was performed.
