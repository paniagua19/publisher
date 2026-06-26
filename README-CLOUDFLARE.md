# Cómo subir esto a Cloudflare (sin programar, todo desde el navegador)

Esta versión no necesita Python, ni terminal, ni instalar nada en tu
computadora. Todo se hace copiando y pegando dentro del sitio de Cloudflare.

Vas a usar **Cloudflare Workers** (no "Pages" — Pages es para sitios
estáticos; esto necesita lógica de servidor y un lugar donde guardar tu
sesión de TikTok, que es justo lo que Workers ofrece).

---

## Paso 1 — Crea tu cuenta de Cloudflare

Entra a https://dash.cloudflare.com/sign-up y crea una cuenta gratis (con tu
correo). No necesitas tener un dominio propio.

## Paso 2 — Crea el "KV Namespace" (donde se guarda tu sesión de TikTok)

1. En el panel izquierdo, busca **Storage & Bindings** (o "Workers KV").
2. Crea un namespace nuevo. El nombre puede ser el que quieras, por ejemplo
   `tiktok-tokens`.
3. Guárdalo — no necesitas hacer nada más con él todavía, lo vas a conectar
   en el Paso 4.

## Paso 3 — Crea el Worker y pega el código

1. En el panel izquierdo, ve a **Workers & Pages** (o **Compute → Workers**,
   el nombre exacto puede variar un poco según cuándo lo veas).
2. Dale a **Create** → **Create Worker**.
3. Ponle un nombre, por ejemplo `tiktok-publisher`. Cloudflare te va a
   asignar una URL fija parecida a:
   `https://tiktok-publisher.tu-usuario.workers.dev`
   **Apunta esa URL, la vas a necesitar en el Paso 6.**
4. Te abre un editor de código en el navegador. Borra lo que venga por
   defecto y pega **todo** el contenido del archivo `worker.js` que te
   entregué.
5. Dale a **Deploy** / **Save and deploy**.

## Paso 4 — Conecta el KV Namespace al Worker

1. Dentro de tu Worker, ve a la pestaña **Settings** → **Bindings**
   (o "Variables and Bindings", según la versión del panel).
2. Agrega un binding de tipo **KV Namespace**.
3. En "Variable name" escribe exactamente: `TOKENS`
   (en mayúsculas, tiene que coincidir con lo que dice el código).
4. En "KV Namespace" selecciona el que creaste en el Paso 2.
5. Guarda.

## Paso 5 — Agrega tus credenciales de TikTok como "Secrets"

1. En la misma sección de **Settings**, busca **Variables and Secrets**
   (o "Environment Variables").
2. Agrega dos variables de tipo **Secret** (encriptadas, no se ven después):
   - `TIKTOK_CLIENT_KEY` → tu Client Key de TikTok for Developers
   - `TIKTOK_CLIENT_SECRET` → tu Client Secret de TikTok for Developers
3. Guarda y vuelve a desplegar si te lo pide.

(Si todavía no tienes esas credenciales: entra a
https://developers.tiktok.com/, crea una app, agrega los productos
**Login Kit** y **Content Posting API**, y activa **Direct Post** dentro de
Content Posting API. Ahí te dan el Client Key y el Client Secret.)

## Paso 6 — Registra la URL de tu Worker en TikTok

1. Vuelve a la configuración de tu app en https://developers.tiktok.com/
2. En **Redirect URI**, pega la URL de tu Worker + `/callback`, por ejemplo:
   `https://tiktok-publisher.tu-usuario.workers.dev/callback`
3. Tiene que quedar **idéntica** (mismas mayúsculas, sin espacios, con o sin
   `/` al final según lo que pidas, pero igual en ambos lados).
4. Guarda los cambios en TikTok for Developers.

## Paso 7 — Pruébalo

Abre en el navegador la URL de tu Worker (la del Paso 3, sin `/callback`).
Deberías ver el panel con el botón **"Conectar con TikTok"**. Dale clic,
autoriza, y ya puedes subir tu primer video de prueba.

---

## Cosas que debes saber de esta versión

- **Mientras tu app no esté auditada por TikTok**, todo lo que publiques
  saldrá en modo privado ("solo para ti"). Esto lo decide TikTok, no este
  código — ver la sección de auditoría más abajo.
- El plan gratis de Cloudflare Workers acepta archivos de hasta **100MB**
  por solicitud. Para videos cortos de TikTok normalmente es más que
  suficiente; si subes algo más pesado, Cloudflare lo va a rechazar antes
  de que llegue al Worker.
- Tu sesión de TikTok (el "token") se guarda en el KV Namespace que creaste.
  Si algún día quieres cerrar sesión, hay un botón "Desconectar" dentro del
  panel, o puedes borrar el valor a mano desde Storage & Bindings.
- No subas tu `TIKTOK_CLIENT_SECRET` a ningún repositorio público ni lo
  compartas — por eso se guarda como "Secret" en Cloudflare y no se escribe
  en el código.

## Sobre la auditoría de TikTok

Esto es igual sin importar dónde alojes el código (Cloudflare, tu propia
computadora, otro servidor): TikTok exige que tu app pase una auditoría
para poder publicar contenido público. Mientras no la pases, tus
publicaciones salen en modo "solo para ti". Para pedir la auditoría, vas al
portal de developers.tiktok.com, te van a pedir tu caso de uso, una política
de privacidad, y una demo de la app funcionando — el proceso típico toma de
2 a 4 semanas.

## Si algo no coincide con lo que ves en pantalla

Cloudflare actualiza su panel de tanto en tanto y algún nombre de botón
puede variar levemente respecto a lo descrito aquí. Si no encuentras algo,
busca en su ayuda oficial: https://developers.cloudflare.com/workers/ o usa
el buscador dentro del propio panel de Cloudflare.
