import { createHmac, timingSafeEqual } from "node:crypto"

// CloudHike Jobs (https://cloudhike.dev/docs/jobs): a worker calls a public URL
// of ours and waits for the answer. It only reports the final answer, so
// anything streamed while a run works has to reach the browser another way.

export type JobRun = {
  id: string
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled"
  error: string | null
}

function jobsRequest(path: string, init?: RequestInit) {
  if (!process.env.JOBS_API_URL || !process.env.JOBS_API_KEY) {
    throw new Error("JOBS_API_URL and JOBS_API_KEY must be set to build screens.")
  }
  return fetch(`${process.env.JOBS_API_URL}${path}`, {
    ...init,
    headers: { "content-type": "application/json", "x-api-key": process.env.JOBS_API_KEY },
  })
}

/** Where Jobs reaches this app. It refuses localhost, so local development needs a tunnel. */
function publicUrl(path: string) {
  const base = process.env.JOBS_PUBLIC_URL || process.env.NEXT_PUBLIC_APP_URL
  if (!base || /^https?:\/\/(localhost|127\.0\.0\.1)\b/.test(base)) {
    throw new Error(`CloudHike Jobs can't reach "${base}". Set JOBS_PUBLIC_URL to this app's public URL or a tunnel to it.`)
  }
  return new URL(path, base).toString()
}

/** How long Jobs lets one run work. The longest on the Free plan is the default. */
export function jobTimeoutSeconds() {
  return Number(process.env.JOBS_TIMEOUT_SECONDS) || 300
}

/** Jobs refused to start a run. `status` is its HTTP answer, so a caller can tell a 429 or 5xx from the rest. */
export class JobsError extends Error {
  readonly status: number

  constructor(status: number, detail: string) {
    super(`CloudHike Jobs answered ${status}: ${detail}`)
    this.name = "JobsError"
    this.status = status
  }
}

/**
 * Starts a run that POSTs `body` to `path` on this app, `delaySeconds` from now. Results are read by polling, so no
 * webhook is sent. `timeoutSeconds` defaults to `jobTimeoutSeconds()`.
 */
export async function startJobRun({
  path,
  body,
  retries,
  delaySeconds = 0,
  timeoutSeconds,
}: {
  path: string
  body: unknown
  retries: number
  delaySeconds?: number
  timeoutSeconds?: number
}) {
  const response = await jobsRequest("/runs", {
    method: "POST",
    body: JSON.stringify({
      url: publicUrl(path),
      method: "POST",
      body,
      retries,
      // The longest on the Free plan. Pro allows up to 3600.
      timeoutSeconds: timeoutSeconds ?? jobTimeoutSeconds(),
      ...(delaySeconds > 0 ? { delaySeconds } : {}),
      callbackUrl: null,
    }),
  })
  if (!response.ok) throw new JobsError(response.status, await response.text())
  const run = (await response.json()) as JobRun
  return run.id
}

export async function getJobRun(id: string) {
  const response = await jobsRequest(`/runs/${id}`)
  if (!response.ok) throw new Error(`CloudHike Jobs answered ${response.status}: ${await response.text()}`)
  return (await response.json()) as JobRun
}

/** Whether a request really came from CloudHike Jobs, and recently. */
export function verifyJobSignature(body: string, header: string | null) {
  const parts = Object.fromEntries((header ?? "").split(",").map((part) => part.split("=")))
  const timestamp = Number(parts.t)
  if (!timestamp || Math.abs(Date.now() / 1000 - timestamp) > 300 || !process.env.JOBS_API_KEY) return false
  const expected = Buffer.from(createHmac("sha256", process.env.JOBS_API_KEY).update(`${timestamp}.${body}`).digest("hex"))
  const actual = Buffer.from(parts.v1 ?? "")
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
