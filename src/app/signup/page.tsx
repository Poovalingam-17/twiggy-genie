"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { CounterLogoMark } from "@/components/FoodMarks";
import { findCityMismatch } from "@/domain/geo";
import { DIET_VALUES, KNOWN_CITIES, type KnownCity } from "@/domain/types";

const KNOWN_ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"];

export default function SignupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState<string>("Bengaluru");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState<string>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState("500");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function toggleAllergen(item: string) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const mismatch = findCityMismatch({ city: city as KnownCity, address });
    if (mismatch.mismatch) {
      setError(mismatch.message);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          email,
          password,
          city,
          address,
          diet,
          allergens,
          default_budget: budget.trim() ? Number(budget) : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? "Signup failed.");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Network error while creating account.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6 py-10 text-[#14213D]">
      <Link href="/" className="mb-7 inline-flex items-center gap-2 text-lg font-bold">
        <CounterLogoMark />
        <span>Twiggy Genie</span>
      </Link>

      <h1 className="text-2xl font-bold tracking-tight">Create account</h1>
      <p className="mt-1 text-sm text-[#14213D]/70">
        Your allergens and diet are enforced in code on every search, bill line, preview, and order.
      </p>

      <form
        onSubmit={onSubmit}
        className="mt-6 space-y-4 border-y border-[#14213D] bg-white px-5 py-6"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-sm font-medium" htmlFor="name">
              Name
            </label>
            <input
              id="name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full border border-[#14213D]/35 bg-[#FBFCFD] px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-medium" htmlFor="city">
              City
            </label>
            <select
              id="city"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="mt-1 w-full border border-[#14213D]/35 bg-[#FBFCFD] px-3 py-2 text-sm"
            >
              {KNOWN_CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>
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
            Password (minimum 8 characters)
          </label>
          <input
            id="password"
            type="password"
            minLength={8}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full border border-[#14213D]/35 bg-[#FBFCFD] px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="block text-sm font-medium" htmlFor="address">
            Delivery address
          </label>
          <input
            id="address"
            required
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="e.g. 12 MG Road, Indiranagar"
            className="mt-1 w-full border border-[#14213D]/35 bg-[#FBFCFD] px-3 py-2 text-sm"
          />
          {(() => {
            const check = findCityMismatch({ city: city as KnownCity, address });
            if (!check.mismatch) return null;
            return (
              <p role="alert" className="mt-1.5 border-l-2 border-[#C62828] pl-2 text-xs text-[#C62828]">
                {check.message}
              </p>
            );
          })()}
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-sm font-medium" htmlFor="diet">
              Diet
            </label>
            <select
              id="diet"
              value={diet}
              onChange={(e) => setDiet(e.target.value)}
              className="mt-1 w-full border border-[#14213D]/35 bg-[#FBFCFD] px-3 py-2 text-sm"
            >
              {DIET_VALUES.map((d) => (
                <option key={d} value={d}>
                  {d === "nonveg" ? "Non-veg" : d.charAt(0).toUpperCase() + d.slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium" htmlFor="budget">
              Default budget (₹)
            </label>
            <input
              id="budget"
              type="number"
              min={1}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="mt-1 w-full border border-[#14213D]/35 bg-[#FBFCFD] px-3 py-2 text-sm tabular-nums"
            />
          </div>
        </div>
        <div>
          <span className="block text-sm font-medium">Allergens</span>
          <div className="mt-2 flex flex-wrap gap-2">
            {KNOWN_ALLERGENS.map((a) => (
              <label
                key={a}
                className="flex cursor-pointer items-center gap-1.5 border border-[#D5DCE6] px-2.5 py-1 text-xs"
              >
                <input
                  type="checkbox"
                  checked={allergens.includes(a)}
                  onChange={() => toggleAllergen(a)}
                />
                {a.replace("_", " ")}
              </label>
            ))}
          </div>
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
          {loading ? "Creating account..." : "Create account"}
        </button>
      </form>

      <p className="mt-5 text-sm text-[#14213D]/75">
        Already have an account?{" "}
        <Link href="/login" className="font-semibold text-[#14213D] underline underline-offset-2">
          Sign in
        </Link>
      </p>
    </main>
  );
}
