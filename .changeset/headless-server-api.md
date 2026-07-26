---
"@better-auth/api-key": minor
"@better-auth/core": minor
"better-auth": minor
---

Add a first-class request-independent `auth.server` API for trusted workers and
internal services. Core user/session operations and the admin, organization,
username, and API-key plugins now expose typed server namespaces that operate
directly on shared adapter state without headers, cookies, or an actor session.
