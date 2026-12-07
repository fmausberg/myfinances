"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { NavigationIcon } from "./navigation-icon";

export function SignOutButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function signOut() {
    setPending(true);
    setError("");
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error("Sign out failed");
      router.replace("/login");
      router.refresh();
    } catch {
      setError("Abmelden fehlgeschlagen. Bitte versuche es erneut.");
    } finally {
      setPending(false);
    }
  }
  return <>
    <button type="button" onClick={signOut} disabled={pending} aria-label="Abmelden" title={error || "Abmelden"} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-emerald-700 disabled:opacity-50"><NavigationIcon name="logout" /></button>
    {error && <p role="alert" className="sr-only">{error}</p>}
  </>;
}
