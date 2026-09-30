function retrySeconds(body) {
  const value = Number(body?.retryAfter);
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
}

export function erpAuthFailureMessage(action, status, body) {
  const verifying = action === "verify-otp";

  if (status === 404) {
    return verifying
      ? "This OTP request was not found or has expired. Send a new OTP."
      : "This WhatsApp number is not registered in Paras ERP. Ask your ERP administrator to add or activate the user.";
  }
  if (status === 403) {
    return "This ERP account is inactive or is not allowed to use this application. Contact your ERP administrator.";
  }
  if (status === 429) {
    const seconds = retrySeconds(body);
    return seconds
      ? `Too many OTP requests or attempts. Wait ${seconds} seconds and try again.`
      : "Too many OTP requests or attempts. Wait a few minutes and try again.";
  }
  if (status === 401) {
    return verifying
      ? "The OTP is incorrect or has expired. Check the latest WhatsApp message and try again."
      : "The ERP login service rejected this application's credentials. Contact the system administrator.";
  }
  if (status === 502 && !verifying) {
    return "Paras ERP could not send the WhatsApp OTP. Check WhatsApp service availability and try again.";
  }
  if (status >= 500) return "Paras ERP login service is temporarily unavailable. Try again shortly.";
  return verifying
    ? "OTP verification failed. Send a new OTP and try again."
    : "OTP could not be sent. Confirm the registered WhatsApp number and try again.";
}

