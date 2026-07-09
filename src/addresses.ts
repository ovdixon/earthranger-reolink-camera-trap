export function normalizeEmailAddress(value: string) {
  const trimmed = value.trim()
  const bracketMatch = trimmed.match(/<([^<>]+)>/)
  const address = bracketMatch ? bracketMatch[1] : trimmed

  return address.trim().toLowerCase()
}
