# Approved lesson SPLIT-8: pre-split hot tables

Approved by the platform maintainer on 7 Dec 2026 after a verified run on the YugabyteDB 2026.1.3.2 lab.

Rule: create a new hot, hash-keyed table with SPLIT INTO 8 TABLETS. Without it the lab gives the table a single tablet, so every write lands on one tablet until automatic splitting catches up.

Measured with yb_table_properties: CREATE TABLE ... PRIMARY KEY ((tenant_id) HASH, id) gave 1 tablet; the same statement with SPLIT INTO 8 TABLETS gave 8.
