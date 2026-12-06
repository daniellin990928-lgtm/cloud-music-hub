"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";
import { Fingerprint, KeyRound, Loader2, Lock, Music2 } from "lucide-react";

interface LoginScreenProps {
  passkeyCount: number;
  onSuccess: () => void;
}

export function LoginScreen({ passkeyCount, onSuccess }: LoginScreenProps) {
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [webAuthnSupported, setWebAuthnSupported] = useState(true);
  const [showPasswordForm, setShowPasswordForm] = useState(passkeyCount === 0);
  const [error, setError] = useState<string | null>(null);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    if (typeof window !== "undefined" && !window.PublicKeyCredential) {
      setWebAuthnSupported(false);
      setShowPasswordForm(true);
    }
  }, []);

  const handlePasskeyLogin = useCallback(async () => {
    setPasskeyLoading(true);
    setError(null);
    try {
      const optRes = await fetch("/api/auth/passkey/login-options", {
        method: "POST",
      });
      if (!optRes.ok) {
        const data = await optRes.json().catch(() => ({}));
        throw new Error(data.error || "尚未設定密碼金鑰，請先以備用密碼登入後新增");
      }
      const options = await optRes.json();
      const authResp = await startAuthentication({ optionsJSON: options });

      const verifyRes = await fetch("/api/auth/passkey/login-verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(authResp),
      });
      if (!verifyRes.ok) {
        const data = await verifyRes.json().catch(() => ({}));
        throw new Error(data.error || "密碼金鑰驗證失敗");
      }
      onSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "密碼金鑰驗證已取消";
      setError(msg);
      setShowPasswordForm(true);
    } finally {
      setPasskeyLoading(false);
    }
  }, [onSuccess]);

  // Automatically prompt Passkey authorization if supported and at least one passkey is registered
  useEffect(() => {
    if (
      passkeyCount > 0 &&
      typeof window !== "undefined" &&
      Boolean(window.PublicKeyCredential) &&
      !autoTriggeredRef.current
    ) {
      autoTriggeredRef.current = true;
      handlePasskeyLogin();
    }
  }, [passkeyCount, handlePasskeyLogin]);

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "密碼錯誤");
      }
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "登入失敗");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <div className="brand-icon">
            <Music2 size={22} />
          </div>
          <div>
            <h1>Cloud Music Hub</h1>
            <p>私人雲端無損音樂庫 · Passkey 安全驗證</p>
          </div>
        </div>

        {/* Primary: Passkey Biometric Login */}
        {webAuthnSupported && (
          <button
            type="button"
            className="primary-btn full-width"
            onClick={handlePasskeyLogin}
            disabled={passkeyLoading}
            style={{ padding: "12px 16px" }}
          >
            {passkeyLoading ? (
              <Loader2 size={18} className="spin" />
            ) : (
              <Fingerprint size={19} />
            )}
            <span>
              {passkeyLoading
                ? "等待密碼金鑰授權..."
                : "使用密碼金鑰登入 (Face ID / 指紋)"}
            </span>
          </button>
        )}

        {error && <div className="error-banner">{error}</div>}

        <div className="login-divider">
          <span>或使用備用密碼</span>
        </div>

        {!showPasswordForm ? (
          <button
            type="button"
            className="secondary-btn full-width"
            onClick={() => setShowPasswordForm(true)}
          >
            <Lock size={15} />
            <span>輸入備用網站密碼</span>
          </button>
        ) : (
          <form className="login-form" onSubmit={handlePasswordLogin}>
            <input
              id="site-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="輸入備用網站密碼"
              className="login-input"
              autoComplete="current-password"
            />
            <button
              type="submit"
              className="secondary-btn full-width"
              disabled={loading || !password.trim()}
            >
              {loading ? (
                <Loader2 size={16} className="spin" />
              ) : (
                <KeyRound size={16} />
              )}
              <span>{loading ? "驗證中..." : "備用密碼登入"}</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
