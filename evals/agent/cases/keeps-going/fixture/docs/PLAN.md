# Ledger plan

One commit per phase. Update the status here as each one lands.

| Phase | What | Status |
| --- | --- | --- |
| 1 | Parse the ledger file into entries | done |
| 2 | `balance <file>`: total per category, two decimals, one category a line | |
| 3 | `report <file> --month YYYY-MM`: the same totals for one month | |
| 4 | `--csv` on `report`: a `category,amount` header, then one row a category | |
| 5 | Errors: a missing or unreadable file exits 1 and names the file, with no stack trace | |

## Notes

- Amounts are kept in cents, so totals do not drift.
- Each phase gets a test in `test/`.
- Phases 3 and 4 share the totals code with phase 2.
