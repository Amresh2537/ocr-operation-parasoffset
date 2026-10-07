// Reserve before contacting WhatsApp. The phone _id makes parallel first sends
// and cooldown checks atomic across application instances.
export async function claimOtpSend(db, phone, now = new Date()) {
  try {
    await db.collection('otp_send_limits').findOneAndUpdate({
      _id: phone, nextAllowedAt: { $lte: now },
    }, { $set: { nextAllowedAt: new Date(now.getTime() + 60_000), expiresAt: new Date(now.getTime() + 10 * 60_000) } }, {
      upsert: true, returnDocument: 'after',
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    throw Object.assign(new Error('Wait 60 seconds before requesting another OTP.'), { status: 429 });
  }
}
