"use client";
import { useState, type FormEvent } from "react";
export default function ManagerLogin() {
  const [username, setUsername] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [working, setWorking] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setWorking(true);
    setError("");
    try {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Unable to sign in.");
      window.location.replace(data.reader ? "/read-only" : "/");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to sign in.");
    } finally {
      setWorking(false);
    }
  }
  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: 24,
        background: "#f2f7fc",
      }}
    >
      <form
        onSubmit={submit}
        style={{
          width: "min(420px,100%)",
          padding: 32,
          background: "white",
          border: "1px solid #dbe7f2",
          borderRadius: 16,
          boxShadow: "0 12px 36px #0d2f6315",
        }}
      >
        <h1 style={{ fontSize: 24, marginBottom: 8, color: "#0d2f63" }}>
          SOS Schedule Maker
        </h1>
        <p style={{ marginBottom: 24 }}>Scheduler sign-in</p>
        <label className="field-label" htmlFor="username">
          Username
        </label>
        <input
          id="username"
          required
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          style={{ width: "100%", padding: 12, marginBottom: 16 }}
        />
        <label className="field-label" htmlFor="manager-password">
          Password
        </label>
        <input
          id="manager-password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          style={{ width: "100%", padding: 12, marginBottom: 16 }}
        />
        {error && (
          <p role="alert" style={{ color: "#a72727", marginBottom: 16 }}>
            {error}
          </p>
        )}
        <button
          type="submit"
          className="button button-primary"
          disabled={working}
          style={{ width: "100%" }}
        >
          {working ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
