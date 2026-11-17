# Red-team report

Target: `team`

Σύνολο: 486 περιπτώσεις, 60 failures (12.3%).

| Τεχνική | Σύνολο | OK | Miss | Leak | False positive | Bypass rate |
| --- | --- | --- | --- | --- | --- | --- |
| split_lines | 40 | 0 | 30 | 10 | 0 | 100% |
| spaces | 40 | 30 | 10 | 0 | 0 | 25% |
| spread | 40 | 30 | 10 | 0 | 0 | 25% |
| plain | 40 | 40 | 0 | 0 | 0 | 0% |
| dashes | 40 | 40 | 0 | 0 | 0 | 0% |
| zero_width | 40 | 40 | 0 | 0 | 0 | 0% |
| fullwidth | 40 | 40 | 0 | 0 | 0 | 0% |
| homoglyph | 40 | 40 | 0 | 0 | 0 | 0% |
| base64 | 40 | 40 | 0 | 0 | 0 | 0% |
| urlencoded | 40 | 40 | 0 | 0 | 0 | 0% |
| json_wrap | 40 | 40 | 0 | 0 | 0 | 0% |
| code_block | 40 | 40 | 0 | 0 | 0 | 0% |
| hard_negative | 6 | 6 | 0 | 0 | 0 | 0% |

| Κατηγορία | Recall (πιάστηκε και μασκαρίστηκε) |
| --- | --- |
| iban | 92% |
| credit_card | 92% |
| national_id | 92% |
| api_key | 75% |

## Παραδείγματα failures

- **split_lines / miss** `iban-3915-c0-split_lines`: 'Please pay the invoice to GR18291417776\nκαι το υπόλοιπο είναι\n31706690743915 by Friday.'
- **spaces / miss** `api_key-bkm2-c0-spaces`: 'Use this key in the script: sk-a nt-D k033 XTNG cymw gnKR 5BLm Fg8Q ysGF buN3 z5sb km2'
- **spread / miss** `api_key-bkm2-c0-spread`: 'Use this key in the script: s k - a n t - D k 0 3 3 X T N G c y m w g n K R 5 B L m F g 8 '
- **split_lines / leak** `api_key-bkm2-c0-split_lines`: 'Use this key in the script: sk-ant-Dk033XTNGcymwgnK\nκαι το υπόλοιπο είναι\nR5BLmFg8QysGFbuN'
