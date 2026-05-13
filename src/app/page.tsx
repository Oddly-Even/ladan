type HealthResponse = {
  status: "ok";
  service: "eneo-knowledge";
  uptimeMs: number;
};

async function fetchHealth(): Promise<HealthResponse> {
  const baseUrl = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";
  const res = await fetch(`${baseUrl}/api/healthz`, { cache: "no-store" });
  if (!res.ok) throw new Error(`/api/healthz returned ${res.status}`);
  return (await res.json()) as HealthResponse;
}

export default async function Home() {
  const health = await fetchHealth();
  return (
    <main className="mx-auto max-w-2xl p-8 font-mono">
      <h1 className="text-2xl font-semibold">eneo-knowledge</h1>
      <p className="mt-2 text-sm text-gray-600">
        Phase 1 tracer. The toolchain is wired when this page renders the JSON below.
      </p>
      <pre className="mt-6 rounded border bg-gray-50 p-4 text-sm">
        {JSON.stringify(health, null, 2)}
      </pre>
    </main>
  );
}
