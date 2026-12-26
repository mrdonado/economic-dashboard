#!/usr/bin/env node

/**
 * Builds compact, plot-ready historical series without rewriting existing data.
 *
 * Data is bucketed as follows: monthly before this year, weekly for this year
 * (except the current ISO week), and daily during the current ISO week.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eiaObservations } from './eia-history.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT_DIR = join(ROOT, 'public', 'data', 'history')
const START_DATE = '1950-01-01'
const TODAY = isoDate(new Date())

// Yahoo Finance supplies traded instruments. FRED supplies the liquidity proxy;
// Alternative.me supplies crypto sentiment; the SPR series comes directly from
// the EIA's public weekly history table.
const SERIES = [
  { id: 'brent', label: 'Brent crude', source: 'yahoo', symbol: 'BZ=F', unit: 'USD/barrel' },
  { id: 'gold', label: 'Gold', source: 'yahoo', symbol: 'GC=F', unit: 'USD/troy ounce' },
  { id: 'silver', label: 'Silver', source: 'yahoo', symbol: 'SI=F', unit: 'USD/troy ounce' },
  { id: 'copper', label: 'Copper', source: 'yahoo', symbol: 'HG=F', unit: 'USD/pound' },
  { id: 'wti', label: 'WTI crude', source: 'yahoo', symbol: 'CL=F', unit: 'USD/barrel' },
  { id: 'sp500', label: 'S&P 500', source: 'yahoo', symbol: '^GSPC', unit: 'index points' },
  { id: 'nasdaq100', label: 'Nasdaq 100', source: 'yahoo', symbol: '^NDX', unit: 'index points' },
  { id: 'vix', label: 'VIX', source: 'yahoo', symbol: '^VIX', unit: 'index points' },
  { id: 'dxy', label: 'US Dollar Index', source: 'yahoo', symbol: 'DX-Y.NYB', unit: 'index points' },
  { id: 'nikkei', label: 'Nikkei 225', source: 'yahoo', symbol: '^N225', unit: 'index points' },
  { id: 'dax', label: 'DAX', source: 'yahoo', symbol: '^GDAXI', unit: 'index points' },
  { id: 'ibex', label: 'IBEX 35', source: 'yahoo', symbol: '^IBEX', unit: 'index points' },
  { id: 'bitcoin', label: 'Bitcoin', source: 'yahoo', symbol: 'BTC-USD', unit: 'USD' },
  { id: 'fear-greed-crypto', label: 'Crypto Fear & Greed', source: 'alternative-me', symbol: 'FNG', unit: '0-100 index' },
  { id: 'liquidity', label: 'US M2 money stock', source: 'fred', symbol: 'M2SL', unit: 'billions USD' },
  { id: 'us10y', label: 'US 10Y Treasury yield', source: 'fred', symbol: 'DGS10', unit: 'percent', minExclusive: 0 },
  { id: 'yield-spread', label: 'US 10Y-2Y Treasury spread', source: 'fred', symbol: 'T10Y2Y', unit: 'percentage points' },
  { id: 'cpi-yoy', label: 'US CPI YoY', source: 'fred', symbol: 'CPIAUCSL', unit: 'percent', transform: 'yoy' },
  { id: 'unemployment', label: 'US unemployment rate', source: 'fred', symbol: 'UNRATE', unit: 'percent' },
  { id: 'hy-spread', label: 'US high-yield credit spread', source: 'fred', symbol: 'BAMLH0A0HYM2', unit: 'percentage points' },
  { id: 'oil-reserves', label: 'US Strategic Petroleum Reserve', source: 'eia', symbol: 'WCSSTUS1', unit: 'thousand barrels' },
]

function isoDate(date) {
  return date.toISOString().slice(0, 10)
}

function mondayOf(date) {
  const value = new Date(`${isoDate(date)}T00:00:00Z`)
  const offset = (value.getUTCDay() + 6) % 7
  value.setUTCDate(value.getUTCDate() - offset)
  return value
}

function bucketFor(date) {
  const year = date.getUTCFullYear()
  const currentYear = new Date(`${TODAY}T00:00:00Z`).getUTCFullYear()
  if (year < currentYear) return isoDate(new Date(Date.UTC(year, date.getUTCMonth(), 1)))

  const thisMonday = mondayOf(new Date(`${TODAY}T00:00:00Z`))
  if (date >= thisMonday) return isoDate(date)
  return isoDate(mondayOf(date))
}

function desiredBuckets() {
  const start = new Date(`${START_DATE}T00:00:00Z`)
  const end = new Date(`${TODAY}T00:00:00Z`)
  const result = new Set()
  for (let date = start; date <= end; date.setUTCDate(date.getUTCDate() + 1)) result.add(bucketFor(date))
  return [...result].sort()
}

const ALL_BUCKETS = desiredBuckets()

async function getJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return fallback
    throw error
  }
}

async function yahooObservations(symbol, from) {
  const period1 = Math.floor(new Date(`${from}T00:00:00Z`).getTime() / 1000)
  const period2 = Math.floor((new Date(`${TODAY}T00:00:00Z`).getTime() + 86_400_000) / 1000)
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d&events=history`
  const response = await fetch(url, { headers: { 'User-Agent': 'economic-dashboard-history/1.0' } })
  if (!response.ok) throw new Error(`Yahoo request failed (${response.status}) for ${symbol}`)
  const chart = (await response.json()).chart.result?.[0]
  if (!chart) throw new Error(`Yahoo returned no chart data for ${symbol}`)
  const timestamps = chart.timestamp ?? []
  const closeValues = chart.indicators?.quote?.[0]?.close ?? []
  return timestamps.map((timestamp, index) => ({
    date: isoDate(new Date(timestamp * 1000)),
    value: closeValues[index],
  })).filter((point) => Number.isFinite(point.value))
}

function yearOverYear(points) {
  const valueByDate = new Map(points.map((point) => [point.date, point.value]))
  return points.map((point) => {
    const priorDate = `${Number(point.date.slice(0, 4)) - 1}${point.date.slice(4)}`
    const prior = valueByDate.get(priorDate)
    return { date: point.date, value: prior ? ((point.value / prior) - 1) * 100 : Number.NaN }
  }).filter((point) => Number.isFinite(point.value))
}

function validValueFor(series, value) {
  return Number.isFinite(value)
    && (series.allowZero === true || value !== 0)
    && (series.minExclusive === undefined || value > series.minExclusive)
}

async function fredObservations(series, from) {
  const { symbol, transform } = series
  const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(symbol)}&cos=Close&coed=${TODAY}`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`FRED request failed (${response.status}) for ${symbol}`)
  const lines = (await response.text()).trim().split(/\r?\n/)
  const points = lines.slice(1).map((line) => {
    const divider = line.indexOf(',')
    const rawValue = line.slice(divider + 1).trim()
    return { date: line.slice(0, divider), value: rawValue && rawValue !== '.' ? Number(rawValue) : Number.NaN }
  }).filter((point) => validValueFor(series, point.value))
  return (transform === 'yoy' ? yearOverYear(points) : points)
    .filter((point) => point.date >= from && validValueFor(series, point.value))
}

async function alternativeMeObservations(_symbol, from) {
  const response = await fetch('https://api.alternative.me/fng/?limit=0&format=json')
  if (!response.ok) throw new Error(`Alternative.me request failed (${response.status})`)
  const payload = await response.json()
  return (payload.data ?? []).map((point) => ({
    date: isoDate(new Date(Number(point.timestamp) * 1000)),
    value: Number(point.value),
  })).filter((point) => point.date >= from && Number.isFinite(point.value))
}

function compact(series, observations, missing) {
  const newestValueByBucket = new Map()
  for (const point of observations) {
    const bucket = bucketFor(new Date(`${point.date}T00:00:00Z`))
    if (missing.has(bucket) && validValueFor(series, point.value)) newestValueByBucket.set(bucket, point)
  }
  return newestValueByBucket
}

async function updateSeries(series) {
  const path = join(OUTPUT_DIR, `${series.id}.json`)
  const existing = await getJson(path, { version: 1, series, points: [], unavailableBuckets: [] })
  const points = new Map(existing.points.filter((point) => validValueFor(series, point.value)).map((point) => [point.date, point]))
  const unavailable = new Set(existing.unavailableBuckets ?? [])
  const missing = new Set(ALL_BUCKETS.filter((bucket) => !points.has(bucket) && !unavailable.has(bucket)))
  const isEia = series.source === 'eia'

  if (missing.size === 0 && !isEia) {
    if (JSON.stringify(existing.series) !== JSON.stringify(series)) {
      await writeFile(path, `${JSON.stringify({ ...existing, series, generatedAt: new Date().toISOString() }, null, 2)}\n`)
      console.log(`${series.id}: metadata updated`)
      return
    }
    console.log(`${series.id}: already complete`)
    return
  }

  const from = [...missing].sort()[0]
  console.log(isEia ? `${series.id}: requesting published weekly history`
    : `${series.id}: requesting ${missing.size} missing buckets from ${from}`)
  let observed
  if (isEia) {
    try {
      observed = await eiaObservations(series.symbol)
    } catch (error) {
      const message = `${series.id}: ${error.message}. Keeping existing history.`
      const warning = message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
      console.warn(process.env.GITHUB_ACTIONS === 'true' ? `::warning::${warning}` : `Warning: ${message}`)
      return
    }
    observed = observed.filter((point) => point.date <= TODAY)
  } else {
    observed = series.source === 'yahoo' ? await yahooObservations(series.symbol, from)
      : series.source === 'fred' ? await fredObservations(series, from)
        : await alternativeMeObservations(series.symbol, from)
  }
  // Weekly EIA observations are published after their observation date. Recover
  // buckets previously marked unavailable, and leave unpublished dates pending.
  const candidates = isEia ? new Set(ALL_BUCKETS.filter((bucket) => !points.has(bucket))) : missing
  const found = compact(series, observed, candidates)
  for (const [bucket, point] of found) {
    points.set(bucket, { date: bucket, value: point.value, observedAt: point.date })
    unavailable.delete(bucket)
  }
  let newUnavailable = 0
  for (const bucket of missing) {
    if (!found.has(bucket) && (!isEia || bucket <= (observed.at(-1)?.date ?? ''))) {
      unavailable.add(bucket)
      newUnavailable++
    }
  }
  if (isEia && found.size === 0 && newUnavailable === 0 && JSON.stringify(existing.series) === JSON.stringify(series)) {
    console.log(`${series.id}: no new published observations`)
    return
  }

  const output = {
    version: 1,
    series,
    generatedAt: new Date().toISOString(),
    resolution: { beforeCurrentYear: 'monthly', currentYear: 'weekly', currentWeek: 'daily' },
    points: [...points.values()].sort((a, b) => a.date.localeCompare(b.date)),
    unavailableBuckets: [...unavailable].sort(),
  }
  await writeFile(path, `${JSON.stringify(output, null, 2)}\n`)
  console.log(`${series.id}: saved ${found.size} values; ${newUnavailable} unavailable buckets recorded`)
}

await mkdir(OUTPUT_DIR, { recursive: true })
const failures = []
for (const series of SERIES) {
  try { await updateSeries(series) } catch (error) {
    failures.push(`${series.id}: ${error.message}`)
    console.error(failures.at(-1))
  }
}
if (failures.length) {
  console.error(`\n${failures.length} series failed. Existing JSON files were left intact.`)
  process.exitCode = 1
}
