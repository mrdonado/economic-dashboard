// EIA's public weekly history table reports stocks in thousand barrels.
export async function eiaObservations(symbol) {
  const params = new URLSearchParams({ n: 'PET', s: symbol, f: 'W' })
  const url = `https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?${params}`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`EIA request failed (${response.status}) for ${symbol}`)
  return parseEiaWeeklyHistory(await response.text())
}

export function parseEiaWeeklyHistory(html) {
  const points = []
  for (const [, row] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    // Each history row starts with a year/month, then alternates dates and values.
    const cells = [...row.matchAll(/<td\b[^>]*\bclass=["'](B[356])["'][^>]*>([^<]*)<\/td>/gi)]
      .map(([, kind, text]) => [kind.toUpperCase(), text.replaceAll('&nbsp;', ' ').trim()])
    if (cells[0]?.[0] !== 'B6') continue
    const year = /^(\d{4})-[A-Za-z]{3}$/.exec(cells[0][1])?.[1]
    if (!year) continue
    for (let index = 1; index < cells.length; index += 2) {
      const [dateKind, day] = cells[index]
      const [valueKind, rawValue] = cells[index + 1] ?? []
      if (dateKind !== 'B5' || valueKind !== 'B3') throw new Error('Unexpected EIA history table format')
      if (!day && !rawValue) continue
      if (!/^\d{2}\/\d{2}$/.test(day) || !/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(rawValue)) {
        throw new Error('Unexpected EIA history observation')
      }
      const date = `${year}-${day.replace('/', '-')}`
      const time = new Date(`${date}T00:00:00Z`)
      const value = Number(rawValue.replaceAll(',', ''))
      if (!Number.isFinite(+time) || time.toISOString().slice(0, 10) !== date || !Number.isSafeInteger(value)) {
        throw new Error('Invalid EIA history observation')
      }
      points.push({ date, value })
    }
  }
  if (points.length === 0) throw new Error('EIA returned no weekly history observations')
  return points.sort((a, b) => a.date.localeCompare(b.date))
}
