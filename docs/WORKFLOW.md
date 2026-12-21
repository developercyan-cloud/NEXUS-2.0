# NEXUS workflow

NEXUS stage statuses: `not_started`, `pending`, `in_progress`, `approved`, `rejected`, `needs_correction`, `external_pending`, `externally_verified`, `completed`.

A stage must not be marked externally verified without a verifiable result from an authorized provider. A NEXUS approval is not an Uber approval or activation.

| # | Stage | Purpose |
|---|---|---|
| 1 | Account creation | Driver profile and verified contact details |
| 2 | Personal information | Basic identity and address details required for the selected market |
| 3 | Driver license | Issuer, validity dates, and private front/back document uploads |
| 4 | Vehicle | Vehicle attributes required for the market/product |
| 5 | Vehicle documents | Registration, insurance, and inspection where applicable |
| 6 | Consent and authorization | Capture explicit permissions before external checks |
| 7 | External checks | Record authorized criminal/MVR provider references and outcomes |
| 8 | Document review | Review submitted files and request corrections |
| 9 | Final review | NEXUS administrative review |
| 10 | Completion | Close NEXUS case; record external platform status only with verified evidence |

## Roles

- Driver: create and update their own application and view feedback.
- Moderator: read-only access to permitted cases and documents.
- Superadmin: manage users, cases, stages, reviews, and audit history.

## Market configuration

Requirements differ by location, service type, and vehicle. Configure these as versioned market rules. Do not assume Miami or any single city is the only supported market.
