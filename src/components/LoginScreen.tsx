"use client";

import React, { useState } from "react";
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
  const [error, setError] = useState<string | null>(null);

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

  const handlePasskeyLogin = async () => {
    setPasskeyLoading(true);
    setError(null);
    try {
      const optRes = await fetch("/api/auth/passkey/login-options", {
        method: "POST",
      });
      if (!optRes.ok) {
        const data = await optRes.json().catch(() => ({}));
        throw new Error(data.error || "無法啟動密碼金鑰登入");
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
      const msg = err instanceof Error ? err.message : "密碼金鑰登入取消或失敗";
      setError(msg);
    } finally {
      setPasskeyLoading(false);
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
            <p>私人雲端無損音樂庫</p>
          </div>
        </div>

        <form className="login-form" onSubmit={handlePasswordLogin}>
          <label className="login-label" htmlFor="site-password">
            <Lock size={14} />
            <span>網站登入密碼</span>
          </label>
          <input
            id="site-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="輸入密碼以進入音樂庫"
            className="login-input"
            autoComplete="current-password"
          />

          {error && <div className="error-banner">{error}</div>}

          <button
            type="submit"
            className="primary-btn full-width"
            disabled={loading || !password.trim()}
          >
            {loading ? (
              <Loader2 size={16} className="spin" />
            ) : (
              <KeyRound size={16} />
            )}
            <span>{loading ? "驗證中..." : "使用密碼登入"}</span>
          </button>
        </form>

        {passkeyCount > 0 && (
          <>
            <div className="login-divider">
              <span>或</span>
            </div>
            <button
              type="button"
              className="secondary-btn full-width passkey-btn"
              onClick={handlePasskeyLogin}
              disabled={passkeyLoading}
            >
              {passkeyLoading ? (
                <Loader2 size={17} className="spin" />
              ) : (
                <Fingerprint size={18} />
              )}
              <span>
                {passkeyLoading
                  ? "等待生物辨識..."
                  : "使用密碼金鑰登入 (Face ID / 指紋)"}
              </span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
