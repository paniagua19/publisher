/**
 * Panel personal para publicar directo en TikTok — versión Cloudflare Workers.
 *
 * Requiere, configurados en el Worker (ver README-CLOUDFLARE.md):
 *   - Secrets:  TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET
 *   - Binding KV con el nombre exacto: TOKENS
 *
 * No necesitas servidor propio, ngrok, ni Python: esto corre dentro de
 * Cloudflare y queda accesible en https://tu-worker.tu-cuenta.workers.dev
 *
 * IMPORTANTE — mientras esta app no esté auditada por TikTok, todo lo que
 * publiques saldrá en modo "solo para ti" (SELF_ONLY). Es una regla de
 * TikTok, no de este código.
 */

const AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const CREATOR_INFO_URL = "https://open.tiktokapis.com/v2/post/publish/creator_info/query/";
const VIDEO_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/video/init/";
const STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/";

const CHUNK_SIZE = 10 * 1024 * 1024; // 10MB, dentro del rango que acepta TikTok
const SESSION_KEY = "session";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/" && request.method === "GET") {
        return await handleHome(env);
      }
      if (url.pathname === "/login" && request.method === "GET") {
        return await handleLogin(url, env);
      }
      if (url.pathname === "/callback" && request.method === "GET") {
        return await handleCallback(url, env);
      }
      if (url.pathname === "/logout" && request.method === "GET") {
        await env.TOKENS.delete(SESSION_KEY);
        return Response.redirect(url.origin + "/", 302);
      }
      if (url.pathname === "/publish" && request.method === "POST") {
        return await handlePublish(request, env);
      }
      return new Response("No encontrado", { status: 404 });
    } catch (err) {
      return htmlResponse(
        page(`<h1>Error inesperado</h1><div class="banner error">${escapeHtml(err.message || String(err))}</div>
              <a class="btn btn-secondary" href="/">Volver</a>`),
        500
      );
    }
  },
};

// ---------- helpers de token ----------

async function getValidAccessToken(env) {
  const raw = await env.TOKENS.get(SESSION_KEY);
  if (!raw) return null;
  const tokens = JSON.parse(raw);

  const expiresAt = tokens.obtained_at + tokens.expires_in;
  if (Date.now() / 1000 < expiresAt - 60) {
    return tokens.access_token;
  }

  // El access token dura 24h, lo renovamos con el refresh_token
  const resp = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_key: env.TIKTOK_CLIENT_KEY,
      client_secret: env.TIKTOK_CLIENT_SECRET,
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
    }),
  });
  if (!resp.ok) return null;
  const fresh = await resp.json();
  fresh.obtained_at = Date.now() / 1000;
  await env.TOKENS.put(SESSION_KEY, JSON.stringify(fresh));
  return fresh.access_token;
}

// ---------- rutas ----------

async function handleHome(env) {
  const accessToken = await getValidAccessToken(env);
  if (!accessToken) {
    return htmlResponse(page(renderLogin()));
  }

  const creatorResp = await fetch(CREATOR_INFO_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
  });

  if (!creatorResp.ok) {
    return htmlResponse(
      page(renderLogin("No se pudo leer tu info de creador. Intenta iniciar sesión de nuevo."))
    );
  }

  const creatorJson = await creatorResp.json();
  const creator = creatorJson.data || {};
  return htmlResponse(page(renderForm(creator)));
}

async function handleLogin(url, env) {
  const state = crypto.randomUUID();
  await env.TOKENS.put(`oauth_state:${state}`, "1", { expirationTtl: 600 });

  const redirectUri = `${url.origin}/callback`;
  const params = new URLSearchParams({
    client_key: env.TIKTOK_CLIENT_KEY,
    scope: "user.info.basic,video.publish",
    response_type: "code",
    redirect_uri: redirectUri,
    state,
  });
  return Response.redirect(`${AUTH_URL}?${params.toString()}`, 302);
}

async function handleCallback(url, env) {
  const params = url.searchParams;

  if (params.get("error")) {
    const desc = params.get("error_description") || params.get("error");
    return htmlResponse(page(renderLogin(`TikTok rechazó la autorización: ${escapeHtml(desc)}`)));
  }

  const state = params.get("state");
  const stored = state ? await env.TOKENS.get(`oauth_state:${state}`) : null;
  if (!stored) {
    return htmlResponse(
      page(renderLogin("El parámetro 'state' no es válido o ya venció, intenta de nuevo."))
    );
  }
  await env.TOKENS.delete(`oauth_state:${state}`);

  const code = params.get("code");
  const redirectUri = `${url.origin}/callback`;

  const tokenResp = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_key: env.TIKTOK_CLIENT_KEY,
      client_secret: env.TIKTOK_CLIENT_SECRET,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }),
  });

  const tokenData = await tokenResp.json();
  if (!tokenResp.ok || tokenData.error) {
    return htmlResponse(
      page(renderLogin(`No se pudo completar el login: ${escapeHtml(JSON.stringify(tokenData))}`))
    );
  }

  tokenData.obtained_at = Date.now() / 1000;
  await env.TOKENS.put(SESSION_KEY, JSON.stringify(tokenData));
  return Response.redirect(url.origin + "/", 302);
}

async function handlePublish(request, env) {
  const accessToken = await getValidAccessToken(env);
  if (!accessToken) return Response.redirect(new URL(request.url).origin + "/", 302);

  const formData = await request.formData();
  const videoFile = formData.get("video");
  const title = (formData.get("title") || "").toString().trim();
  const hashtagsRaw = (formData.get("hashtags") || "").toString().trim();
  const privacyLevel = formData.get("privacy_level");
  const isOwnBrand = formData.get("is_own_brand") !== null;
  const isBrandedContent = formData.get("is_branded_content") !== null;

  if (!videoFile || typeof videoFile === "string" || !videoFile.size || !title || !privacyLevel) {
    return htmlResponse(page(renderResult(false, "Falta el video, el título o el nivel de privacidad.")));
  }

  if (isBrandedContent && privacyLevel === "SELF_ONLY") {
    return htmlResponse(
      page(renderResult(false, "TikTok no permite que el 'contenido de marca' sea privado. Elige otro nivel de privacidad."))
    );
  }

  const hashtags = hashtagsRaw
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `#${t.replace(/^#/, "")}`)
    .join(" ");
  const caption = `${title} ${hashtags}`.trim();

  const videoBuffer = await videoFile.arrayBuffer();
  const videoSize = videoBuffer.byteLength;
  const totalChunks = Math.max(1, Math.ceil(videoSize / CHUNK_SIZE));

  const initBody = {
    post_info: {
      title: caption,
      privacy_level: privacyLevel,
      disable_duet: false,
      disable_comment: false,
      disable_stitch: false,
      brand_organic_toggle: isOwnBrand,
      brand_content_toggle: isBrandedContent,
    },
    source_info: {
      source: "FILE_UPLOAD",
      video_size: videoSize,
      chunk_size: Math.min(CHUNK_SIZE, videoSize),
      total_chunk_count: totalChunks,
    },
    post_mode: "DIRECT_POST",
    media_type: "VIDEO",
  };

  const initResp = await fetch(VIDEO_INIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify(initBody),
  });
  const initData = await initResp.json();

  if (!initResp.ok || (initData.error && initData.error.code !== "ok")) {
    return htmlResponse(
      page(renderResult(false, `TikTok rechazó la inicialización: ${escapeHtml(JSON.stringify(initData))}`))
    );
  }

  const publishId = initData.data.publish_id;
  const uploadUrl = initData.data.upload_url;

  for (let i = 0; i < totalChunks; i++) {
    const start = i * CHUNK_SIZE;
    const end = Math.min(start + CHUNK_SIZE, videoSize) - 1;
    const chunk = videoBuffer.slice(start, end + 1);

    const putResp = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Range": `bytes ${start}-${end}/${videoSize}`,
        "Content-Length": String(chunk.byteLength),
        "Content-Type": "video/mp4",
      },
      body: chunk,
    });

    if (![200, 201, 206].includes(putResp.status)) {
      const text = await putResp.text();
      return htmlResponse(
        page(renderResult(false, `Falló la subida del video (parte ${i + 1} de ${totalChunks}): ${putResp.status} ${escapeHtml(text)}`))
      );
    }
  }

  let finalStatus = null;
  for (let i = 0; i < 20; i++) {
    const statusResp = await fetch(STATUS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify({ publish_id: publishId }),
    });
    const statusData = (await statusResp.json()).data || {};
    finalStatus = statusData.status;
    if (["PUBLISH_COMPLETE", "FAILED", "SEND_TO_USER_INBOX"].includes(finalStatus)) break;
    await sleep(3000);
  }

  if (finalStatus === "PUBLISH_COMPLETE") {
    return htmlResponse(
      page(renderResult(true, "¡Publicado! Revisa tu perfil de TikTok (si tu app no está auditada, lo verás como privado/solo para ti)."))
    );
  }
  if (finalStatus === "SEND_TO_USER_INBOX") {
    return htmlResponse(
      page(renderResult(true, "El video se envió a tu bandeja de TikTok. Abre la app y termina de publicarlo desde ahí."))
    );
  }
  return htmlResponse(page(renderResult(false, `No se pudo confirmar la publicación. Último estado: ${escapeHtml(String(finalStatus))}`)));
}

// ---------- utilidades ----------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function htmlResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=UTF-8" },
  });
}

// ---------- vistas (HTML) ----------

function renderLogin(error) {
  return `
    ${error ? `<div class="banner error">${escapeHtml(error)}</div>` : ""}
    <h1>Publica directo en tu TikTok desde aquí</h1>
    <p class="sub">Conecta tu cuenta una vez. Después solo subes el video, escribes el título,
       marcas si es contenido publicitario y le das publicar.</p>
    <div class="card">
      <div class="step">
        <div class="step-num">1</div>
        <div class="step-body">
          <strong>Conecta tu cuenta de TikTok</strong>
          <p class="hint">Te llevará a la pantalla oficial de TikTok para autorizar esta app.</p>
          <a class="btn" href="/login" style="text-decoration:none; margin-top:14px;">Conectar con TikTok</a>
        </div>
      </div>
    </div>
    <p class="hint" style="margin-top:18px;">
      Nota: mientras esta app no esté auditada por TikTok, lo que publiques saldrá como
      "solo para ti" (privado). Eso lo decide TikTok, no esta app.
    </p>`;
}

function renderForm(creator) {
  const levels = creator.privacy_level_options || ["SELF_ONLY"];
  const options = levels
    .map((lvl) => `<option value="${escapeHtml(lvl)}">${escapeHtml(lvl.replace(/_/g, " "))}</option>`)
    .join("");

  return `
    <div class="creator-pill">
      ${creator.creator_avatar_url ? `<img src="${escapeHtml(creator.creator_avatar_url)}" alt="">` : ""}
      <span class="name">@${escapeHtml(creator.creator_nickname || "tu cuenta")}</span>
      <a class="logout" href="/logout">Desconectar</a>
    </div>

    <h1>Nueva publicación</h1>
    <p class="sub">Se publicará directamente en tu perfil con el Content Posting API de TikTok.</p>

    <form class="card" action="/publish" method="post" enctype="multipart/form-data">
      <div class="step">
        <div class="step-num">1</div>
        <div class="step-body">
          <label class="field-label" for="video">Video</label>
          <input type="file" id="video" name="video" accept="video/mp4,video/webm" required>
          ${creator.max_video_post_duration_sec ? `<p class="hint">Duración máxima permitida en tu cuenta: ${creator.max_video_post_duration_sec} segundos. Tamaño máximo del archivo: 100MB.</p>` : `<p class="hint">Tamaño máximo del archivo: 100MB.</p>`}
        </div>
      </div>

      <div class="step">
        <div class="step-num">2</div>
        <div class="step-body">
          <label class="field-label" for="title">Título / descripción</label>
          <textarea id="title" name="title" placeholder="Escribe el título de tu video..." required></textarea>

          <label class="field-label" for="hashtags" style="margin-top:16px;">Hashtags</label>
          <input type="text" id="hashtags" name="hashtags" placeholder="fyp parati viral (con o sin #, como prefieras)">
          <p class="hint">Se agregan automáticamente al final del título, como los usa TikTok.</p>
        </div>
      </div>

      <div class="step">
        <div class="step-num">3</div>
        <div class="step-body">
          <label class="field-label">¿Es contenido publicitario / de marca?</label>
          <div class="check-row">
            <input type="checkbox" id="is_own_brand" name="is_own_brand">
            <label for="is_own_brand">Estoy promocionando algo mío (se etiqueta como "Contenido promocional")</label>
          </div>
          <div class="check-row">
            <input type="checkbox" id="is_branded_content" name="is_branded_content">
            <label for="is_branded_content">Es contenido patrocinado / de otra marca (no puede ser privado)</label>
          </div>
        </div>
      </div>

      <div class="step">
        <div class="step-num">4</div>
        <div class="step-body">
          <label class="field-label" for="privacy_level">¿Quién puede verlo?</label>
          <select id="privacy_level" name="privacy_level" required>${options}</select>
        </div>
      </div>

      <button class="btn" type="submit">Publicar en TikTok</button>
    </form>`;
}

function renderResult(ok, message) {
  return `
    <h1>${ok ? "Listo" : "Algo no salió bien"}</h1>
    <div class="banner ${ok ? "ok" : "error"}">${escapeHtml(message)}</div>
    <a class="btn btn-secondary" href="/" style="text-decoration:none; display:inline-block; width:auto;">Volver al panel</a>`;
}

function page(bodyHtml) {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Panel de Publicación — TikTok</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: #131318; --surface: #1c1c24; --surface-2: #24242e; --border: #34343f;
    --text: #f1f0ee; --text-dim: #9a99a6; --accent: #fc2c55; --accent-2: #25f4ee; --radius: 14px;
  }
  * { box-sizing: border-box; }
  body { margin:0; background: radial-gradient(circle at 15% 0%, #1a1a22 0%, var(--bg) 55%); color: var(--text); font-family:'Inter',sans-serif; min-height:100vh; }
  .wrap { max-width:640px; margin:0 auto; padding:48px 24px 80px; }
  .brand-row { display:flex; align-items:center; gap:10px; margin-bottom:36px; }
  .dot { width:9px; height:9px; border-radius:50%; background:var(--accent); animation:pulse 2s infinite; }
  @keyframes pulse { 0%{box-shadow:0 0 0 0 rgba(252,44,85,.55);} 70%{box-shadow:0 0 0 8px rgba(252,44,85,0);} 100%{box-shadow:0 0 0 0 rgba(252,44,85,0);} }
  .brand-row span { font-family:'JetBrains Mono',monospace; font-size:12px; letter-spacing:.12em; text-transform:uppercase; color:var(--text-dim); }
  h1 { font-family:'Space Grotesk',sans-serif; font-size:30px; line-height:1.15; margin:0 0 8px; letter-spacing:-.01em; }
  .sub { color:var(--text-dim); font-size:15px; margin:0 0 32px; max-width:480px; }
  .card { background:var(--surface); border:1px solid var(--border); border-radius:var(--radius); padding:28px; }
  .step { display:flex; gap:14px; padding:22px 0; border-top:1px solid var(--border); }
  .step:first-of-type { border-top:none; padding-top:0; }
  .step-num { font-family:'JetBrains Mono',monospace; font-size:12px; color:var(--accent-2); border:1px solid var(--border); border-radius:8px; width:26px; height:26px; display:flex; align-items:center; justify-content:center; flex-shrink:0; }
  .step-body { flex:1; }
  label.field-label { display:block; font-size:13px; font-weight:600; margin-bottom:8px; }
  .hint { color:var(--text-dim); font-size:12.5px; margin:4px 0 0; }
  input[type="text"], textarea, select, input[type="file"] { width:100%; background:var(--surface-2); border:1px solid var(--border); border-radius:9px; color:var(--text); padding:11px 12px; font-family:'Inter',sans-serif; font-size:14px; }
  textarea { resize:vertical; min-height:70px; }
  input:focus, textarea:focus, select:focus { outline:2px solid var(--accent-2); outline-offset:1px; }
  .check-row { display:flex; align-items:flex-start; gap:10px; margin-top:10px; font-size:13.5px; }
  .check-row input { margin-top:3px; }
  .btn { display:inline-flex; align-items:center; justify-content:center; gap:8px; background:var(--accent); color:#15151a; font-weight:600; font-size:14.5px; border:none; border-radius:10px; padding:13px 22px; cursor:pointer; width:100%; margin-top:24px; }
  .btn:hover { filter:brightness(1.08); }
  .btn-secondary { background:transparent; color:var(--text-dim); border:1px solid var(--border); }
  .creator-pill { display:flex; align-items:center; gap:10px; background:var(--surface-2); border:1px solid var(--border); border-radius:999px; padding:6px 14px 6px 6px; margin-bottom:28px; width:fit-content; }
  .creator-pill img { width:28px; height:28px; border-radius:50%; border:1px solid var(--border); }
  .creator-pill .name { font-size:13.5px; font-weight:600; }
  .creator-pill .logout { margin-left:8px; color:var(--text-dim); font-size:12px; text-decoration:none; border-left:1px solid var(--border); padding-left:10px; }
  .banner { border-radius:10px; padding:12px 14px; font-size:13.5px; margin-bottom:22px; border:1px solid; }
  .banner.error { background:rgba(255,92,92,.08); border-color:rgba(255,92,92,.4); color:#ffb3b3; }
  .banner.ok { background:rgba(37,244,238,.08); border-color:rgba(37,244,238,.4); color:#b6fbf8; }
</style>
</head>
<body>
<div class="wrap">
  <div class="brand-row"><span class="dot"></span><span>Panel personal · Publicación directa a TikTok</span></div>
  ${bodyHtml}
</div>
</body>
</html>`;
}
