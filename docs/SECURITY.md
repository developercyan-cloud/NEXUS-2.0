# Security baseline

- Enforce server-side authentication and role-based authorization on every protected endpoint.
- Roles: driver, moderator (read-only), superadmin.
- Use secure, HttpOnly, SameSite cookies or a vetted bearer-token strategy; store only password hashes using a modern password-hashing algorithm.
- Require MFA for privileged accounts before production.
- Keep uploaded documents in private object storage. Authorize each download; use short-lived signed URLs where appropriate.
- Validate file size, extension, detected content type, and scan uploads for malware before review.
- Never log access tokens, passwords, OTPs, complete SSNs, or document contents.
- Do not collect Uber credentials or OTPs. Do not store a full SSN; use an authorized verification provider and its reference/result.
- Record explicit consent for each external check, including purpose, timestamp, policy version, and actor.
- Audit administrative changes with actor, timestamp, target, action, reason, and before/after values where safe.
- Configure HTTPS, secret rotation, backups, retention policies, and least-privilege database/storage credentials.
- Treat external verification and Uber activation as separate from NEXUS workflow states.
- Before production, complete a privacy/security review and applicable legal review for each operating jurisdiction.
