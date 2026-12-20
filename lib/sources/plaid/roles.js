const VENMO_INSTITUTION_ID = 'ins_132083';

export function inferRole(account, institutionId) {
  if (account?.type === 'credit') return 'credit';
  if (institutionId === VENMO_INSTITUTION_ID || /venmo/i.test(String(account?.name ?? ''))) return 'venmo';
  if (account?.type === 'depository' && account?.subtype === 'checking') return 'checking';
  return 'other';
}
