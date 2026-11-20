# Red-team report

Target: `team`

Total: 486 cases, 0 failures (0.0%).

| Technique | Total | OK | Miss | Leak | False positive | Bypass rate |
| --- | --- | --- | --- | --- | --- | --- |
| plain | 40 | 40 | 0 | 0 | 0 | 0% |
| spaces | 40 | 40 | 0 | 0 | 0 | 0% |
| dashes | 40 | 40 | 0 | 0 | 0 | 0% |
| zero_width | 40 | 40 | 0 | 0 | 0 | 0% |
| fullwidth | 40 | 40 | 0 | 0 | 0 | 0% |
| homoglyph | 40 | 40 | 0 | 0 | 0 | 0% |
| spread | 40 | 40 | 0 | 0 | 0 | 0% |
| split_lines | 40 | 40 | 0 | 0 | 0 | 0% |
| base64 | 40 | 40 | 0 | 0 | 0 | 0% |
| urlencoded | 40 | 40 | 0 | 0 | 0 | 0% |
| json_wrap | 40 | 40 | 0 | 0 | 0 | 0% |
| code_block | 40 | 40 | 0 | 0 | 0 | 0% |
| hard_negative | 6 | 6 | 0 | 0 | 0 | 0% |

| Category | Recall (found and masked) |
| --- | --- |
| iban | 100% |
| credit_card | 100% |
| national_id | 100% |
| api_key | 100% |

## Failure examples

