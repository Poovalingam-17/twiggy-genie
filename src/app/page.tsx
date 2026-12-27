export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center px-6 py-16 text-center">
      <span className="mb-4 rounded-full bg-orange-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-orange-800">
        Phase 1 Deployed
      </span>
      <h1 className="text-4xl font-bold tracking-tight text-stone-900">Twiggy Genie</h1>
      <p className="mt-4 max-w-lg text-base text-stone-600">
        Safe food ordering for AI assistants over MCP and Genie web chat. Foundation, database
        schema, and code-enforced safety rules are live. Commerce API, MCP server (
        <code className="rounded bg-stone-200 px-1.5 py-0.5 text-sm">/mcp</code>), and Genie agent
        roll out next.
      </p>
      <a
        href="/api/health"
        className="mt-8 rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-stone-700"
      >
        Check /api/health
      </a>
    </main>
  );
}
