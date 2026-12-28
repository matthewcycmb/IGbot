// B.C. stayed at UTC−7 after March 8, 2026. Older Node and mobile ICU
// releases still predict a fall transition. Keep IANA names in storage and
// only use a compatibility zone if the host is missing the Vancouver change.
const staleVancouver =
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Vancouver',
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(new Date('2027-01-01T22:00:00Z')) !== '15';

export function localZone(zone: string, instant: string) {
  return staleVancouver &&
    zone === 'America/Vancouver' &&
    Date.parse(instant) >= Date.parse('2026-03-09T07:00:00Z')
    ? 'Etc/GMT+7'
    : zone;
}
