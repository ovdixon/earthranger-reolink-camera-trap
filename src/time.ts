export function parseEmailDate(value: string | null, now: Date) {
  if (!value) {
    return now.toISOString()
  }

  const parsed = Date.parse(value)

  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : now.toISOString()
}

export function keyDatePath(isoDate: string) {
  const date = new Date(isoDate)

  if (Number.isNaN(date.getTime())) {
    return 'unknown-date'
  }

  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')

  return `${year}/${month}/${day}`
}
