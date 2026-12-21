// Facts the agreement and privacy policy depend on. Fill these before going live; a value still in
// [brackets] is shown on the page as a highlighted gap so it cannot be missed.
export const legal = {
  operator: '[Operator name]',
  operatorAddress: '[Operator registered address]',
  contactEmail: '[Contact email]',
  serverRegion: 'Singapore',
  governingLaw: '[Country or region of governing law]',
  disputeVenue: '[Location of the competent court]',
  minimumAge: 16,
  logRetentionDays: '[Access log retention in days]',
  effectiveDate: '[Effective date]',
}

export const isPlaceholder = (value: string | number) => typeof value === 'string' && value.startsWith('[')
