// deno-lint-ignore-file no-explicit-any

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const base64 = btoa(binary);
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function importPkcs8PrivateKey(pem: string): Promise<CryptoKey> {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const keyData = Uint8Array.from(atob(cleaned), (c) => c.charCodeAt(0));
  return await crypto.subtle.importKey(
    "pkcs8",
    keyData.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function createJwt(serviceAccount: any): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 60 * 60,
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const key = await importPkcs8PrivateKey(serviceAccount.private_key);
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "RSASSA-PKCS1-v1_5" },
      key,
      new TextEncoder().encode(signingInput),
    ),
  );

  return `${signingInput}.${base64UrlEncode(signature)}`;
}

async function getAccessToken(serviceAccount: any): Promise<string> {
  const jwt = await createJwt(serviceAccount);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`token_exchange_failed: ${res.status} ${text}`);
  }

  const json = await res.json();
  if (!json.access_token) throw new Error("missing_access_token");
  return json.access_token as string;
}

function loadServiceAccount(appType: string): { serviceAccount: any; envName: string } {
  const normalized = appType.trim().toLowerCase();
  const candidates: Array<{ envName: string; isB64: boolean }> = normalized === "resident"
    ? [
        { envName: "FCM_SERVICE_ACCOUNT_JSON_B64_RESIDENT", isB64: true },
        { envName: "FCM_SERVICE_ACCOUNT_JSON_B64", isB64: true },
        { envName: "FCM_SERVICE_ACCOUNT_JSON", isB64: false },
      ]
    : [
        { envName: "FCM_SERVICE_ACCOUNT_JSON_B64_RESPONDER", isB64: true },
        { envName: "FCM_SERVICE_ACCOUNT_JSON_B64", isB64: true },
        { envName: "FCM_SERVICE_ACCOUNT_JSON", isB64: false },
      ];

  for (const candidate of candidates) {
    const raw = Deno.env.get(candidate.envName) ?? "";
    if (!raw) continue;
    const jsonText = candidate.isB64 ? atob(raw) : raw;
    return { serviceAccount: JSON.parse(jsonText), envName: candidate.envName };
  }

  throw new Error(
    `Missing Firebase service account secret for app_type=${normalized || "responder"}`,
  );
}

type SendRequest = {
  token: string;
  title?: string;
  body?: string;
  app_type?: string;
  data?: Record<string, unknown>;
};

Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    // Accept either matching x-edge-secret (DB trigger) or Supabase Authorization Bearer JWT (Admin client).
    const edgeSecret = Deno.env.get("EDGE_FCM_SECRET") ?? "";
    const incomingSecret = req.headers.get("x-edge-secret") ?? "";
    const authHeader = req.headers.get("authorization") ?? "";
    const hasSecret = Boolean(edgeSecret && incomingSecret === edgeSecret);
    const hasBearerJwt = /^Bearer\s+[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+$/i.test(authHeader.trim());
    if (edgeSecret && !hasSecret && !hasBearerJwt) {
      return new Response("Unauthorized", { status: 401 });
    }

    let body: any;
    try {
      body = await req.json();
    } catch (e) {
      return new Response(`Invalid request JSON: ${(e as Error)?.message ?? e}`, { status: 400 });
    }

    if (body?.type === "INSERT" && body?.table === "notifications" && body?.record) {
      return new Response("Webhook format not supported - use direct call", { status: 501 });
    }

    const payload = body as SendRequest;
    if (!payload?.token) {
      return new Response("Missing token", { status: 400 });
    }

    const appType = String(payload.app_type || payload.data?.app_type || "responder").trim().toLowerCase() || "responder";

    let serviceAccount: any;
    let envName = "";
    try {
      const loaded = loadServiceAccount(appType);
      serviceAccount = loaded.serviceAccount;
      envName = loaded.envName;
    } catch (e) {
      return new Response(`Invalid Firebase secret (${envName}): ${(e as Error)?.message ?? e}`, { status: 500 });
    }

    const projectId = serviceAccount.project_id;
    if (!projectId) {
      return new Response("Missing project_id in service account", { status: 500 });
    }

    const accessToken = await getAccessToken(serviceAccount);

    const resolvedTitle =
      payload.title && payload.title.trim().length > 0 ? payload.title : "iReport";
    const resolvedBody =
      payload.body && payload.body.trim().length > 0 ? payload.body : "";

    const stringData: Record<string, string> = {};
    if (payload.data && typeof payload.data === "object") {
      for (const [k, v] of Object.entries(payload.data)) {
        if (v !== undefined && v !== null) {
          stringData[k] = String(v);
        }
      }
    }
    stringData.title = stringData.title || resolvedTitle;
    stringData.body = stringData.body || resolvedBody;
    stringData.app_type = appType;

    // Responder app receives data-only HIGH-priority payloads so onMessageReceived()
    // always runs (even when backgrounded/killed), enforces recipient_id == currentUserId,
    // and builds deep-link TaskStackBuilder intents.
    const message: any = appType === "responder"
      ? {
          message: {
            token: payload.token,
            data: stringData,
            android: {
              priority: "HIGH",
            },
          },
        }
      : {
          message: {
            token: payload.token,
            notification: {
              title: resolvedTitle,
              body: resolvedBody,
            },
            data: stringData,
            android: {
              priority: "HIGH",
              notification: {
                channel_id: "ireport_notifications",
                title: resolvedTitle,
                body: resolvedBody,
              },
            },
          },
        };

    const fcmRes = await fetch(
      `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(message),
      },
    );

    const fcmText = await fcmRes.text();
    if (!fcmRes.ok) {
      return new Response(fcmText, { status: 502 });
    }

    return new Response(fcmText, { status: 200 });
  } catch (e) {
    return new Response(String((e as Error)?.message ?? e), { status: 500 });
  }
});
