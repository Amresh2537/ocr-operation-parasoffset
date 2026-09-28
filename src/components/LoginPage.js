"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

async function request(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Request failed.");
  return body;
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
    setBusy(true);
    setError("");
    try {
      await request("/api/erp/auth/send-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      setStep("otp");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await request("/api/erp/auth/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ otp }),
      });
      router.refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-screen">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-brand"><span className="brand-mark">P</span><span><b>Paras Offset</b><small>Production desk</small></span></div>
        <div className="login-card-copy">
          <p className="section-kicker">Secure workspace</p>
          <h1 id="login-title">Sign in to your ERP workspace</h1>
          <p>Use your registered WhatsApp number to continue. The production dashboard remains locked until ERP verification is complete.</p>
        </div>
        <form onSubmit={step === "phone" ? sendOtp : verifyOtp}>
          {step === "phone" ? <>
            <label className="label" htmlFor="login-phone">WhatsApp number with country code</label>
            <input id="login-phone" className="input" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="919876543210" autoComplete="tel" required />
            <button className="btn full" disabled={busy}>{busy ? "Sending OTP…" : "Send OTP"}</button>
          </> : <>
            <div className="login-sent">OTP sent to <b>{phone}</b></div>
            <label className="label" htmlFor="login-otp">Enter OTP</label>
            <input id="login-otp" className="input" value={otp} onChange={(event) => setOtp(event.target.value)} inputMode="numeric" maxLength={8} autoComplete="one-time-code" autoFocus required />
            <button className="btn full" disabled={busy}>{busy ? "Verifying…" : "Verify & open workspace"}</button>
            <button type="button" className="login-back" disabled={busy} onClick={() => { setStep("phone"); setOtp(""); setError(""); }}>Use a different number</button>
          </>}
          {error ? <p className="login-error" role="alert">{error}</p> : null}
        </form>
        <p className="login-session">Your verified session stays active for 30 days on this device.</p>
      </section>
    </main>
  );
}
