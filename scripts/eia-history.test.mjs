import assert from 'node:assert/strict'
import test from 'node:test'
import { parseEiaWeeklyHistory } from './eia-history.mjs'

test('reads published weekly values in chronological order and skips empty cells', () => {
  const html = `<table>
    <tr><td class='B6'>&nbsp;&nbsp;2026-Jan</td>
      <td class='B5'>01/02&nbsp;</td><td class='B3'>259,447&nbsp;</td>
      <td class='B5'>&nbsp;</td><td class='B3'>&nbsp;&nbsp;&nbsp;</td></tr>
    <tr><td class='B6'>&nbsp;&nbsp;2025-Dec</td>
      <td class='B5'>12/26&nbsp;</td><td class='B3'>263,108&nbsp;</td></tr>
  </table>`

  assert.deepEqual(parseEiaWeeklyHistory(html), [
    { date: '2025-12-26', value: 263108 },
    { date: '2026-01-02', value: 259447 },
  ])
})

test('rejects an error page instead of treating it as empty history', () => {
  assert.throws(() => parseEiaWeeklyHistory('<h1>Service unavailable</h1>'), /no weekly history/)
})

test('rejects invalid observation dates', () => {
  const html = `<tr><td class='B6'>2026-Feb</td>
    <td class='B5'>02/30</td><td class='B3'>259,447</td></tr>`
  assert.throws(() => parseEiaWeeklyHistory(html), /Invalid EIA history observation/)
})
