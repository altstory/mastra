---
'@mastra/pg': patch
---

Fixed workflow runs failing to save in PostgreSQL when two JSON keys become identical after invalid characters are removed. Both values are now kept, and the second key gets a numbered suffix.
