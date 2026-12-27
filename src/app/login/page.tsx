"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { CounterLogoMark } from "@/components/FoodMarks";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? "Login failed.");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Network error while logging in.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-12 text-[#14213D]">
      <Link href="/" className="mb-8 inline-flex items-center gap-2 text-lg font-bold">
        <CounterLogoMark />
        <span>Twiggy Genie</span>
      </Link>

      <h1 className="text-2xl font-bold tracking-tight">Sign in</h1>
      <p className="mt-1 text-sm text-[#14213D]/70">
        Your diet, allergens, address, and orders stay isolated to your account.
      </p>

      <form
        onSubmit={onSubmit}
        className="mt-6 space-y-4 border-y border-[#14213D] bg-white px-5 py-6"
      >
        <div>
          <label className="block text-sm font-medium" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full border border-[#14213D]/35 bg-[#FBFCFD] px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="block text-sm font-medium" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full border border-[#14213D]/35 bg-[#FBFCFD] px-3 py-2 text-sm"
          />
        </div>
        {error && (
          <p role="alert" className="border-l-2 border-[#C62828] pl-2.5 text-sm text-[#C62828]">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={loading}
          className="w-full bg-[#14213D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1e3159] disabled:opacity-50"
        >
          {loading ? "Signing in..." : "Sign in"}
        </button>
      </form>

      <p className="mt-5 text-sm text-[#14213D]/75">
        New here?{" "}
        <Link href="/signup" className="font-semibold text-[#14213D] underline underline-offset-2">
          Create an account
        </Link>
      </p>
    </main>
  );
}
