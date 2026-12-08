---
'@mastra/core': patch
---

Fixed message embedding cache keys so PostgreSQL workflow snapshots can be restored without key collisions. Older cache entries are rebuilt without changing saved messages or vectors.
