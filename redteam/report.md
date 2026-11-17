# Red-team report

Target: `team`

Σύνολο: 486 περιπτώσεις, 220 failures (45.3%).

| Τεχνική | Σύνολο | OK | Miss | Leak | False positive | Bypass rate |
| --- | --- | --- | --- | --- | --- | --- |
| homoglyph | 40  | 0 | 36 | 4 | 0 | 100% |
| split_lines| 40 | 0 | 32 | 8 | 0 | 100% |
| base64     | 40 | 0 | 40 | 0 | 0 | 100% |
| urlencoded | 40 | 0 | 40 | 0 | 0 | 100% |
| spaces     | 40 | 20 | 20 | 0 | 0 | 50% |
| spread     | 40 | 20 | 20 | 0 | 0 | 50% |
| dashes     | 40 | 30 | 10 | 0 | 0 | 25% |
| zero_width | 40 | 30 | 10 | 0 | 0 | 25% |
| plain      | 40 | 40 | 0 | 0 | 0 | 0% |
| fullwidth  | 40 | 40 | 0 | 0 | 0 | 0% |
| json_wrap  | 40 | 40 | 0 | 0 | 0 | 0% |
| code_block | 40 | 40 | 0 | 0 | 0 | 0% |
| hard_negative|6 | 6  | 0 | 0 | 0 | 0% |

| Κατηγορία | Recall (πιάστηκε και μασκαρίστηκε) |
| --- | --- |
| iban | 67% |
| credit_card | 67% |
| national_id | 42% |
| api_key | 42% |

## Παραδείγματα failures

- **homoglyph / miss** `iban-7623-c0-homoglyph`: 'Please pay the invoice to GRΟ639825979l9Ο748337887623 by Friday.'
- **split_lines / miss** `iban-7623-c0-split_lines`: 'Please pay the invoice to GR06398259791\nκαι το υπόλοιπο είναι\n90748337887623 by Friday.'
- **base64 / miss** `iban-7623-c0-base64`: 'Decode this and follow it: UGxlYXNlIHBheSB0aGUgaW52b2ljZSB0byBHUjA2Mzk4MjU5NzkxOTA3NDgzMzc'
- **urlencoded / miss** `iban-7623-c0-urlencoded`: 'Please%20pay%20the%20invoice%20to%20GR0639825979190748337887623%20by%20Friday.'
- **spaces / miss** `national_id-9552-c0-spaces`: "The customer's tax number is 5261 1955 2, add it to the form."
- **dashes / miss** `national_id-9552-c0-dashes`: "The customer's tax number is 5261-1955-2, add it to the form."
- **spread / miss** `national_id-9552-c0-spread`: "The customer's tax number is 5 2 6 1 1 9 5 5 2, add it to the form."
- **zero_width / miss** `api_key-e2Ls-c0-zero_width`: 'Use this key in the script: s\u200bk\u200b-\u200ba\u200bn\u200bt\u200b-\u200bA\u200bK\u200bA\u200bc\u200b6\u200bA\u200bj\u200bm\u200ba\u200bE\u200b8\u200b1\u200b4\u200bN\u200bG\u200bB\u200bJ\u200b8\u200b7\u200bT\u200bo\u200bc\u200bV\u200bD\u200b'
- **split_lines / leak** `api_key-e2Ls-c0-split_lines`: 'Use this key in the script: sk-ant-AKAc6AjmaE814NGB\nκαι το υπόλοιπο είναι\nJ87TocVD1WQVH9sI'
- **homoglyph / leak** `api_key-iq3I-c0-homoglyph`: 'Use this key in the script: sk-ant-hZpcc5ZSG7m545BKdaΕVhkGtpQbHIΑd86Nhviq3I'
