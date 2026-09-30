export function canonicalIndianPhone(value) {
  let digits = String(value ?? "").trim().replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^[6-9][0-9]{9}$/.test(digits)) return `91${digits}`;
  if (/^91[6-9][0-9]{9}$/.test(digits)) return digits;
  return "";
}

export function indianNationalPhoneInput(value) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  return digits.slice(0, 10);
}
