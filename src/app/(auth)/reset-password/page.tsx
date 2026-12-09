"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, Lock, Eye, EyeOff, CheckCircle2, Loader2 } from "lucide-react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { validatePassword } from "@/lib/validation/password-rules";

const EXPIRED_LINK_MESSAGE =
  "This reset link has expired or has already been used. Please request a new password reset link.";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isCheckingLink, setIsCheckingLink] = useState(true);
  const [isLinkInvalid, setIsLinkInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSuccess, setIsSuccess] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let isMounted = true;

    async function validateRecoveryLink() {
      const hash = window.location.hash || "";
      const hashParams = new URLSearchParams(hash.replace(/^#/, ""));
      const searchParams = new URLSearchParams(window.location.search);

      const urlError =
        searchParams.get("error") ||
        hashParams.get("error") ||
        searchParams.get("error_code") ||
        hashParams.get("error_code") ||
        searchParams.get("error_description") ||
        hashParams.get("error_description");

      if (urlError) {
        if (isMounted) {
          setIsLinkInvalid(true);
          setIsCheckingLink(false);
        }
        return;
      }

      const accessToken = hashParams.get("access_token");
      const refreshToken = hashParams.get("refresh_token");
      const code = searchParams.get("code");

      try {
        if (accessToken && refreshToken) {
          const { error: sessionErr } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (sessionErr) {
            if (isMounted) {
              setIsLinkInvalid(true);
              setIsCheckingLink(false);
            }
            return;
          }
        } else if (code) {
          const { error: codeErr } = await supabase.auth.exchangeCodeForSession(code);
          if (codeErr) {
            if (isMounted) {
              setIsLinkInvalid(true);
              setIsCheckingLink(false);
            }
            return;
          }
        } else {
          // No recovery token or code in URL -> invalid/reopened link
          if (isMounted) {
            setIsLinkInvalid(true);
            setIsCheckingLink(false);
          }
          return;
        }

        const { data: { session } } = await supabase.auth.getSession();
        if (!session) {
          if (isMounted) {
            setIsLinkInvalid(true);
            setIsCheckingLink(false);
          }
          return;
        }

        if (isMounted) {
          setIsLinkInvalid(false);
          setIsCheckingLink(false);
        }
      } catch {
        if (isMounted) {
          setIsLinkInvalid(true);
          setIsCheckingLink(false);
        }
      }
    }

    validateRecoveryLink();
    return () => {
      isMounted = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading || isLinkInvalid || isSuccess) return;
    setError(null);

    const validation = validatePassword(password);
    if (!validation.isValid) {
      setError(validation.error || "Password does not meet security requirements.");
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setIsLoading(true);

    try {
      const { error: updateError } = await supabase.auth.updateUser({
        password: password,
      });

      if (updateError) {
        const msg = (updateError.message || "").toLowerCase();
        if (
          msg.includes("session") ||
          msg.includes("expired") ||
          msg.includes("token") ||
          msg.includes("invalid")
        ) {
          setIsLinkInvalid(true);
        } else {
          setError(updateError.message);
        }
        setIsLoading(false);
        return;
      }

      // Clear recovery state & session, disable form, and redirect to login
      setIsSuccess(true);
      try {
        await supabase.auth.signOut();
      } catch {}
      if (typeof window !== "undefined") {
        window.history.replaceState(null, "", "/reset-password");
      }
      setTimeout(() => {
        router.replace("/login");
      }, 2000);
    } catch (err: any) {
      const msg = (err?.message || "").toLowerCase();
      if (msg.includes("session") || msg.includes("expired") || msg.includes("token")) {
        setIsLinkInvalid(true);
      } else {
        setError(err?.message || "Failed to reset password. Please try again.");
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex flex-col min-h-screen px-6 py-8">
      {/* Header */}
      <div className="flex w-full">
        {!isSuccess && (
          <button
            onClick={() => router.back()}
            className="w-10 h-10 bg-gray-100 hover:bg-gray-200 rounded-full flex items-center justify-center transition-colors"
            aria-label="Back"
          >
            <ChevronLeft className="w-5 h-5 text-black" />
          </button>
        )}
      </div>

      {isCheckingLink ? (
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#1352bc] animate-spin" />
        </div>
      ) : isLinkInvalid ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-2">
          <div className="w-16 h-16 bg-red-50 rounded-full flex items-center justify-center mb-6">
            <Lock className="w-8 h-8 text-red-600" />
          </div>
          <h1 className="text-2xl font-bold text-gray-900 mb-3">
            Reset Link Unavailable
          </h1>
          <p className="text-sm text-gray-600 max-w-sm mb-8">
            {EXPIRED_LINK_MESSAGE}
          </p>
          <Link
            href="/forgotPassword"
            className="w-full max-w-xs py-3.5 rounded-full bg-[#1352bc] hover:bg-[#10449c] text-white font-semibold text-sm transition-colors text-center shadow-md"
          >
            Request New Reset Link
          </Link>
        </div>
      ) : !isSuccess ? (
        <>
          {/* Centered Lock Icon */}
          <div className="mt-8 mb-6 flex justify-center">
            <div className="w-16 h-16 bg-[#333333] rounded-lg flex items-center justify-center">
              <Lock className="w-8 h-8 text-white" />
            </div>
          </div>

          {/* Titles */}
          <div className="text-center mb-6">
            <h1 className="text-2xl font-bold text-gray-900 leading-tight">
              Reset Password
            </h1>
            <p className="text-[12px] text-gray-500 mt-2">
              Enter and confirm your new password below.
            </p>
          </div>

          {error && (
            <div className="mb-4 p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl text-center">
              {error}
            </div>
          )}

          {/* Form */}
          {/* Form */}
          <form className="flex flex-col flex-1" onSubmit={handleSubmit}>
            {/* New Password */}
            <div className="flex flex-col mb-4">
              <label className="text-sm text-gray-600 mb-1.5 ml-1">New Password</label>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="At least 8 characters"
                  className="w-full pl-4 pr-11 py-3 border border-gray-300 rounded-full text-sm text-gray-900 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 bg-white"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 pr-4 flex items-center text-gray-400 hover:text-gray-600"
                >
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>

              {/* Password Requirements Checklist */}
              {password.length > 0 && (() => {
                const val = validatePassword(password);
                return (
                  <div className="mt-3 p-3 bg-gray-50 border border-gray-200 rounded-2xl space-y-1.5 text-xs animate-in fade-in">
                    <p className="font-semibold text-gray-700 mb-1 text-[11px]">
                      Password Security Requirements:
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                      <div className={`flex items-center gap-1.5 ${val.reasons.length ? "text-emerald-600 font-medium" : "text-gray-500"}`}>
                        <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${val.reasons.length ? "text-emerald-500" : "text-gray-300"}`} />
                        <span>At least 8 characters</span>
                      </div>
                      <div className={`flex items-center gap-1.5 ${val.reasons.uppercase ? "text-emerald-600 font-medium" : "text-gray-500"}`}>
                        <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${val.reasons.uppercase ? "text-emerald-500" : "text-gray-300"}`} />
                        <span>1 uppercase letter (A-Z)</span>
                      </div>
                      <div className={`flex items-center gap-1.5 ${val.reasons.lowercase ? "text-emerald-600 font-medium" : "text-gray-500"}`}>
                        <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${val.reasons.lowercase ? "text-emerald-500" : "text-gray-300"}`} />
                        <span>1 lowercase letter (a-z)</span>
                      </div>
                      <div className={`flex items-center gap-1.5 ${val.reasons.number ? "text-emerald-600 font-medium" : "text-gray-500"}`}>
                        <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${val.reasons.number ? "text-emerald-500" : "text-gray-300"}`} />
                        <span>1 number (0-9)</span>
                      </div>
                      <div className={`flex items-center gap-1.5 ${val.reasons.specialChar ? "text-emerald-600 font-medium" : "text-gray-500"}`}>
                        <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${val.reasons.specialChar ? "text-emerald-500" : "text-gray-300"}`} />
                        <span>1 special character</span>
                      </div>
                      <div className={`flex items-center gap-1.5 ${val.reasons.notOnlySpaces ? "text-emerald-600 font-medium" : "text-gray-500"}`}>
                        <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${val.reasons.notOnlySpaces ? "text-emerald-500" : "text-gray-300"}`} />
                        <span>No whitespace-only</span>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Confirm Password */}
            <div className="flex flex-col mb-6">
              <label className="text-sm text-gray-600 mb-1.5 ml-1">Confirm Password</label>
              <div className="relative">
                <input
                  type={showConfirmPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="Re-enter your password"
                  className="w-full pl-4 pr-11 py-3 border border-gray-300 rounded-full text-sm text-gray-900 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 bg-white"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  className="absolute inset-y-0 right-0 pr-4 flex items-center text-gray-400 hover:text-gray-600"
                >
                  {showConfirmPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
              {confirmPassword.length > 0 && password !== confirmPassword && (
                <p className="text-[11px] text-red-500 mt-1 ml-2">Passwords do not match</p>
              )}
            </div>

            {/* Submit Button */}
            <div className="mt-auto pt-8 pb-4">
              <button
                type="submit"
                disabled={isLoading || !validatePassword(password).isValid || password !== confirmPassword}
                className="w-full bg-[#1a73e8] hover:bg-[#1557b0] text-white font-semibold text-lg py-3.5 rounded-full transition-colors flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Update Password"}
              </button>
            </div>
          </form>
        </>
      ) : (
        /* Success Screen */
        <div className="flex flex-col flex-1 items-center justify-center text-center my-auto px-2">
          <div className="mb-6 flex justify-center">
            <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center">
              <CheckCircle2 className="w-10 h-10 text-green-600" />
            </div>
          </div>

          <div className="text-center max-w-sm">
            <h1 className="text-2xl font-bold text-gray-900 leading-tight">
              Password Updated!
            </h1>
            <p className="text-sm sm:text-base text-gray-600 mt-3 leading-relaxed">
              Password updated successfully. You may close this window and return to the mobile app to log in.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
