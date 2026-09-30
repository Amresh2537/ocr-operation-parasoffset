"use client";

import Image from "next/image";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { indianNationalPhoneInput } from "@/lib/phone.mjs";

async function request(url, options) {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...options });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Request failed.");
  return body;
}

function WhatsAppIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 11.7a8.4 8.4 0 0 1-12.4 7.4L3.5 20.5l1.4-4.4a8.4 8.4 0 1 1 15.6-4.4Z"/><path d="M8.3 7.7c.2-.4.4-.4.7-.4h.5c.2 0 .4.1.5.4l.8 1.9c.1.2.1.4-.1.6l-.6.8c-.1.2-.2.3 0 .6.5 1 1.3 1.8 2.3 2.3.3.2.5.1.6-.1l.8-1c.2-.2.4-.3.6-.2l1.9.9c.3.1.4.3.4.5 0 .5-.2 1.4-.7 1.9-.5.5-1.2.8-2 .8-.6 0-1.3-.2-2.1-.5a10.5 10.5 0 0 1-5.4-4.8c-.5-.8-.8-1.7-.8-2.4 0-.6.2-1.1.6-1.3Z"/></svg>;
}

export default function LoginPage() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [step, setStep] = useState("phone");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function sendOtp(event) {
    event.preventDefault();
    if (!/^[6-9][0-9]{9}$/.test(phone)) return setError("Enter a valid 10-digit registered mobile number.");
    setBusy(true); setError("");
    try {
      await request("/api/erp/auth/send-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: `91${phone}` }),
      });
      setStep("otp");
    } catch (requestError) { setError(requestError.message); }
    finally { setBusy(false); }
  }

  async function verifyOtp(event) {
    event.preventDefault();
    if (!/^\d{4,8}$/.test(otp)) return setError("Enter the OTP received on WhatsApp.");
    setBusy(true); setError("");
    try {
      await request("/api/erp/auth/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ otp }),
      });
      await request("/api/erp/auth/session", { method: "GET" });
      router.replace("/choose-mode");
      router.refresh();
    } catch (requestError) { setError(requestError.message); }
    finally { setBusy(false); }
  }

  return (
    <main className="auth-screen">
      <div className="auth-shell">
        <header className="auth-brand">
          <Image src="/paras-offset-logo.png" alt="Paras Offset" width={250} height={281} priority />
          <h1>Paras Offset</h1>
          <p>Production Management System</p>
        </header>

        <section className="auth-card" aria-labelledby="login-title">
          <div className="auth-card-heading">
            <h2 id="login-title">{step === "phone" ? "Login" : "Verify OTP"}</h2>
            <p>{step === "phone" ? "Enter your registered mobile number" : `OTP sent to +91 ${phone}`}</p>
          </div>

          <form onSubmit={step === "phone" ? sendOtp : verifyOtp}>
            {step === "phone" ? <>
              <label htmlFor="login-phone">Mobile Number</label>
              <div className="auth-phone-field">
                <span>+91</span>
                <input id="login-phone" value={phone} onChange={(event) => setPhone(indianNationalPhoneInput(event.target.value))} placeholder="10-digit number" inputMode="numeric" autoComplete="tel-national" pattern="[6-9][0-9]{9}" maxLength={10} autoFocus required />
              </div>
              <button className="auth-submit" disabled={busy || phone.length !== 10}>
                <WhatsAppIcon />
                <span>{busy ? "Sending OTP…" : "Send OTP via WhatsApp"}</span>
              </button>
            </> : <>
              <label htmlFor="login-otp">WhatsApp OTP</label>
              <input id="login-otp" className="auth-otp-field" value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, "").slice(0, 8))} placeholder="Enter OTP" inputMode="numeric" autoComplete="one-time-code" minLength={4} maxLength={8} autoFocus required />
              <button className="auth-submit" disabled={busy || otp.length < 4}>
                <WhatsAppIcon />
                <span>{busy ? "Verifying…" : "Verify & Login"}</span>
              </button>
              <button type="button" className="auth-back" disabled={busy} onClick={() => { setStep("phone"); setOtp(""); setError(""); }}>Use a different mobile number</button>
            </>}
            {error ? <p className="auth-error" role="alert">{error}</p> : null}
          </form>
        </section>

        <p className="auth-access-note">Only registered users can log in. Contact your administrator for access.</p>
      </div>
    </main>
  );
}
