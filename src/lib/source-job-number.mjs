// Local source corrections are written by authenticated annotation/review routes
// with reviewer history. A saved row's local note must not change ERP identity.
export function correctedSourceJobNumber(entry) {
  const number = Number(entry?.localJobNumber);
  return Number.isSafeInteger(number) && number > 0 && Number(entry?.jobNumber) === number ? number : null;
}
