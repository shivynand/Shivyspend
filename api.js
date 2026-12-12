// Talks to the Supabase database (PostgREST RPC). No SDK needed.

export function normaliseUrl(u) {
  u = String(u || "").trim().replace(/\/+$/, "").replace(/\/rest\/v1.*$/, "");
  if (!u) return "";
  if (!/^https?:\/\//.test(u)) u = /^[a-z0-9]{10,}$/i.test(u) ? `https://${u}.supabase.co` : `https://${u}`;
  return u;
}

export function rpcBase(cfg) {
  return normaliseUrl(cfg.url) + "/rest/v1/rpc/";
}

export function makeApi(cfg) {
  const base = rpcBase(cfg);
  const headers = { "Content-Type": "application/json", apikey: cfg.anon };
  // Old-style anon keys are JWTs and go in Authorization too; new sb_publishable_ keys don't.
  if (/^eyJ/.test(cfg.anon)) headers.Authorization = "Bearer " + cfg.anon;

  return async function call(fn, args = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15000);
    let res;
    try {
      res = await fetch(base + fn, {
        method: "POST", headers, cache: "no-store", signal: ctl.signal,
        body: JSON.stringify({ key: cfg.key, ...args }),
      });
    } catch (e) {
      const err = new Error("No connection");
      err.offline = true;
      throw err;
    } finally {
      clearTimeout(timer);
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error((body && body.message) || `Server said ${res.status}`);
      err.status = res.status;
      err.code = body && body.code;
      err.auth = err.code === "28P01" || res.status === 401;
      // 5xx and gateway errors are worth retrying later; 4xx are not.
      err.retry = res.status >= 500 || res.status === 408 || res.status === 429;
      throw err;
    }
    return body;
  };
}
