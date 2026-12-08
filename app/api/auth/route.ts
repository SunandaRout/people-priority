import { NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { randomInt, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const scrypt = promisify(scryptCallback);
const OTP_TTL_SECONDS = 60;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const MAX_VERIFY_ATTEMPTS = 3;
const MAX_RESENDS = 3;

type AuthAction = "register" | "login";
type OtpSession = {
  otp: string;
  expiresAt: number;
  attemptsLeft: number;
  resendCount: number;
  action: AuthAction;
  passwordHash?: string;
};

function redisConfig() {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) throw new Error("Authentication storage is not configured. Add KV_REST_API_URL and KV_REST_API_TOKEN in Vercel.");
  return { url: url.replace(/\/$/, ""), token };
}

async function redisCommand<T>(...command: (string | number)[]): Promise<T> {
  const { url, token } = redisConfig();
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command.map(String)),
    cache: "no-store",
  });
  const payload = await response.json();
  if (!response.ok || payload.error) throw new Error("Persistent authentication storage request failed.");
  return payload.result as T;
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, salt, hash] = stored.split("$");
  if (algorithm !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = (await scrypt(password, salt, expected.length)) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

async function sendOtpEmail(toEmail: string, otp: string): Promise<void> {
  const sender = process.env.SMTP_EMAIL;
  const appPassword = process.env.SMTP_APP_PASSWORD;
  if (!sender || !appPassword) throw new Error("Email delivery is not configured. Add SMTP_EMAIL and SMTP_APP_PASSWORD in Vercel.");
  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: sender, pass: appPassword },
  });
  await transporter.sendMail({
    from: `"People's Priorities" <${sender}>`,
    to: toEmail,
    subject: "Your People's Priorities verification code",
    text: `Your verification code is ${otp}. It expires in 60 seconds. If you did not request this code, you can ignore this email.`,
  });
}

function errorResponse(message: string, status = 400) {
  return NextResponse.json({ success: false, message }, { status });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const action = String(body.action || "");
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const otp = String(body.otp || "").trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return errorResponse("Please enter a valid email address.");
    if (!["send-otp", "resend-otp", "verify-otp"].includes(action)) return errorResponse("Invalid authentication action.");

    const userKey = "people-priorities:users";
    const otpKey = `people-priorities:otp:${email}`;

    if (action === "send-otp") {
      const type = body.type as AuthAction;
      if (type !== "register" && type !== "login") return errorResponse("Invalid authentication type.");
      if (password.length < 8) return errorResponse("Password must contain at least 8 characters.");

      const existingHash = await redisCommand<string | null>("HGET", userKey, email);
      if (type === "register" && existingHash) return errorResponse("An account already exists. Please sign in.");
      if (type === "login" && !existingHash) return errorResponse("No account found for this email. Please register first.", 404);
      if (type === "login" && existingHash && !(await verifyPassword(password, existingHash))) {
        return errorResponse("Incorrect email or password.", 401);
      }

      const generatedOtp = String(randomInt(100000, 1000000));
      const session: OtpSession = {
        otp: generatedOtp,
        expiresAt: Date.now() + OTP_TTL_SECONDS * 1000,
        attemptsLeft: MAX_VERIFY_ATTEMPTS,
        resendCount: 0,
        action: type,
        passwordHash: type === "register" ? await hashPassword(password) : undefined,
      };
      await redisCommand("SET", otpKey, JSON.stringify(session), "EX", OTP_TTL_SECONDS);
      try {
        await sendOtpEmail(email, generatedOtp);
      } catch (error) {
        await redisCommand("DEL", otpKey);
        const message = error instanceof Error ? error.message : "Email delivery is unavailable.";
        return errorResponse(message, 503);
      }
      return NextResponse.json({ success: true, message: "Verification code sent to your email." });
    }

    if (action === "resend-otp") {
      const raw = await redisCommand<string | null>("GET", otpKey);
      if (!raw) return errorResponse("Your verification session expired. Please start again.");
      const session = JSON.parse(raw) as OtpSession;
      if (Date.now() > session.expiresAt) {
        await redisCommand("DEL", otpKey);
        return errorResponse("Your verification code expired. Please start again.");
      }
      if (session.resendCount >= MAX_RESENDS) {
        await redisCommand("DEL", otpKey);
        return errorResponse("Maximum resend limit reached. Please start again.");
      }
      session.otp = String(randomInt(100000, 1000000));
      session.expiresAt = Date.now() + OTP_TTL_SECONDS * 1000;
      session.attemptsLeft = MAX_VERIFY_ATTEMPTS;
      session.resendCount += 1;
      await redisCommand("SET", otpKey, JSON.stringify(session), "EX", OTP_TTL_SECONDS);
      try {
        await sendOtpEmail(email, session.otp);
      } catch {
        return errorResponse("We couldn't send the verification email. Please try again later.", 503);
      }
      return NextResponse.json({ success: true, message: "A new verification code has been sent.", resendCount: session.resendCount });
    }

    if (!/^\d{6}$/.test(otp)) return errorResponse("Enter the 6-digit verification code.");
    const raw = await redisCommand<string | null>("GET", otpKey);
    if (!raw) return errorResponse("Your verification session expired. Please request a new code.");
    const session = JSON.parse(raw) as OtpSession;
    if (Date.now() > session.expiresAt) {
      await redisCommand("DEL", otpKey);
      return errorResponse("Your verification code expired. Please request a new one.");
    }

    if (otp !== session.otp) {
      session.attemptsLeft -= 1;
      if (session.attemptsLeft <= 0) {
        await redisCommand("DEL", otpKey);
        return errorResponse("Too many incorrect attempts. Please request a new verification code.");
      }
      await redisCommand("SET", otpKey, JSON.stringify(session), "EX", Math.max(1, Math.ceil((session.expiresAt - Date.now()) / 1000)));
      return NextResponse.json({ success: false, attemptsLeft: session.attemptsLeft, message: `Incorrect code. ${session.attemptsLeft} attempts remaining.` }, { status: 400 });
    }

    if (session.action === "register") {
      if (!session.passwordHash) return errorResponse("Registration session is invalid. Please start again.");
      const created = await redisCommand<number>("HSETNX", userKey, email, session.passwordHash);
      if (created !== 1) {
        await redisCommand("DEL", otpKey);
        return errorResponse("An account already exists. Please sign in.");
      }
    }

    await redisCommand("DEL", otpKey);
    const token = randomBytes(32).toString("hex");
    await redisCommand("SET", `people-priorities:session:${token}`, email, "EX", SESSION_TTL_SECONDS);
    return NextResponse.json({
      success: true,
      message: session.action === "register" ? "Registration verified successfully. You can now sign in." : "Sign in successful.",
      token,
      email,
    });
  } catch (error) {
    console.error("Authentication request failed:", error);
    const message = error instanceof Error ? error.message : "An unexpected authentication error occurred.";
    const status = message.includes("not configured") ? 503 : 500;
    return errorResponse(message, status);
  }
}
