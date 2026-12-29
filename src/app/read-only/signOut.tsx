"use client";
export default function SignOut() {
  return (
    <button
      onClick={async () => {
        await fetch("/api/session", { method: "DELETE" });
        window.location.replace("/login");
      }}
    >
      Sign out
    </button>
  );
}
