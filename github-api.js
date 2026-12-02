/**
 * github-api.js
 * Capa encargada exclusivamente de comunicarse con la API de GitHub.
 *
 * Conceptos clave implementados aquí:
 * 1. API de contenidos: SIEMPRE leemos y escribimos vía
 *    https://api.github.com/repos/{usuario}/{repo}/contents/{ruta}
 *    con cache: 'no-store' para evitar datos viejos en caché.
 * 2. SHA: GitHub identifica cada versión del archivo con un código "sha".
 *    Al guardar (PUT), debemos enviar el último sha conocido para que GitHub
 *    verifique que nadie modificó el archivo mientras tanto (evita pisar cambios).
 * 3. Base64 UTF-8: la API de GitHub intercambia el contenido en Base64.
 *    Usamos TextEncoder y TextDecoder para que las tildes (á, é, í, ó, ú) y la ñ
 *    no se rompan.
 * 4. Lectura con y sin token: al ser un repo público, leer sin token funciona
 *    (con un límite de 60 lecturas por hora por IP). Si hay token cargado, se envía
 *    siempre para tener un límite mucho mayor y poder escribir.
 */

const GitHubAPI = (function () {
  const URL_BASE = 'https://api.github.com';

  /**
   * Deduce usuario y repositorio automáticamente desde la URL de GitHub Pages:
   * Ejemplo: https://USUARIO.github.io/REPOSITORIO/ -> { usuario: 'USUARIO', repo: 'REPOSITORIO' }
   */
  function deducirDesdeGitHubPages() {
    const host = window.location.hostname || '';
    if (!host.endsWith('.github.io')) {
      return { usuario: '', repo: '' };
    }

    const usuario = host.split('.')[0];
    const segmentos = window.location.pathname.split('/').filter(Boolean);
    // Si la URL es usuario.github.io/mi-repo/, el primer segmento es el repositorio.
    // Si está publicado en la raíz (usuario.github.io/), el repo se llama igual que el host.
    const repo = segmentos.length > 0 ? segmentos[0] : host;

    return { usuario, repo };
  }

  /**
   * Codifica un texto UTF-8 (con tildes, ñ, emojis) a Base64.
   */
  function textoABase64(texto) {
    const bytes = new TextEncoder().encode(texto);
    let binario = '';
    for (let i = 0; i < bytes.length; i++) {
      binario += String.fromCharCode(bytes[i]);
    }
    return btoa(binario);
  }

  /**
   * Decodifica un Base64 recibido desde GitHub a texto UTF-8 legible.
   * GitHub incluye saltos de línea en el Base64, por eso primero los limpiamos.
   */
  function base64ATexto(base64) {
    const limpio = String(base64 || '').replace(/\s/g, '');
    const binario = atob(limpio);
    const bytes = new Uint8Array(binario.length);
    for (let i = 0; i < binario.length; i++) {
      bytes[i] = binario.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  /**
   * Arma el mensaje de commit automático con la fecha y hora local:
   * "Actualización de datos – AAAA-MM-DD HH:MM"
   */
  function generarMensajeCommit() {
    const ahora = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const fecha = `${ahora.getFullYear()}-${pad(ahora.getMonth() + 1)}-${pad(ahora.getDate())}`;
    const hora = `${pad(ahora.getHours())}:${pad(ahora.getMinutes())}`;
    return `Actualización de datos – ${fecha} ${hora}`;
  }

  /**
   * Construye los encabezados HTTP.
   * Si hay token, se envía en todas las llamadas (lectura y escritura).
   * NUNCA se imprime el token en la consola.
   */
  function armarEncabezados(token, esEscritura = false) {
    const headers = {
      Accept: 'application/vnd.github+json'
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (esEscritura) {
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  /**
   * Traduce los códigos de error de GitHub y fallos de red a mensajes claros en español.
   */
  function crearErrorLegible(status, accion, tieneToken) {
    const err = new Error();
    err.status = status;

    if (status === 0) {
      err.message = 'Sin conexión a internet. Revisá tu red e intentá de nuevo.';
    } else if (status === 401) {
      err.message = 'Error 401: El token de GitHub es inválido o está vencido. Cargá uno nuevo en Configuración.';
    } else if (status === 403) {
      if (accion === 'leer' && !tieneToken) {
        err.message = 'Error 403: Se alcanzó el límite de lecturas sin token de GitHub. Cargá tu token o esperá unos minutos.';
      } else {
        err.message = 'Error 403: El token no tiene permiso de escritura ("Contents: Read and write") o se alcanzó el límite de la API.';
      }
    } else if (status === 404) {
      err.message = 'Error 404: No se encontró el repositorio, la rama o el archivo. Revisá la configuración.';
    } else if (status === 409) {
      err.message = 'Error 409: El archivo cambió en el servidor desde tu última lectura. No se pisó nada; podés recargar desde GitHub.';
    } else {
      err.message = `Error HTTP ${status} al comunicarse con GitHub.`;
    }

    return err;
  }

  /**
   * Lee el archivo JSON desde la API de GitHub.
   * Devuelve: { datos, sha, existe }
   * Si el archivo aún no existe (404), lanza error 404 para que la app informe y permita crearlo en la primera subida.
   */
  async function leerDatos(config, token) {
    const { usuario, repo, rama, ruta } = config;
    const url = `${URL_BASE}/repos/${encodeURIComponent(usuario)}/${encodeURIComponent(repo)}/contents/${ruta}?ref=${encodeURIComponent(rama)}`;

    let respuesta;
    try {
      respuesta = await fetch(url, {
        method: 'GET',
        headers: armarEncabezados(token, false),
        cache: 'no-store' // Evita que el navegador devuelva una copia vieja
      });
    } catch (_) {
      throw crearErrorLegible(0, 'leer', Boolean(token));
    }

    if (!respuesta.ok) {
      throw crearErrorLegible(respuesta.status, 'leer', Boolean(token));
    }

    const cuerpo = await respuesta.json();
    const textoJson = base64ATexto(cuerpo.content);
    const datos = JSON.parse(textoJson);

    return {
      datos,
      sha: cuerpo.sha // Guardamos el sha para enviarlo en el próximo PUT
    };
  }

  /**
   * Guarda (o crea por primera vez) el archivo JSON en GitHub mediante PUT.
   * Si shaActual es null, GitHub crea el archivo nuevo en la rama indicada.
   * Devuelve el nuevo sha generado por el commit.
   */
  async function guardarDatos(config, token, datos, shaActual) {
    const { usuario, repo, rama, ruta } = config;
    const url = `${URL_BASE}/repos/${encodeURIComponent(usuario)}/${encodeURIComponent(repo)}/contents/${ruta}`;

    // Formateamos el JSON con sangría de 2 espacios para que sea legible en GitHub
    const textoJson = JSON.stringify(datos, null, 2) + '\n';

    const payload = {
      message: generarMensajeCommit(),
      content: textoABase64(textoJson),
      branch: rama
    };

    // Solo enviamos el sha si el archivo ya existía; si no existe, omitirlo permite crearlo.
    if (shaActual) {
      payload.sha = shaActual;
    }

    let respuesta;
    try {
      respuesta = await fetch(url, {
        method: 'PUT',
        headers: armarEncabezados(token, true),
        body: JSON.stringify(payload),
        cache: 'no-store'
      });
    } catch (_) {
      throw crearErrorLegible(0, 'guardar', Boolean(token));
    }

    if (!respuesta.ok) {
      throw crearErrorLegible(respuesta.status, 'guardar', Boolean(token));
    }

    const resultado = await respuesta.json();
    return {
      nuevoSha: resultado.content ? resultado.content.sha : null
    };
  }

  return {
    deducirDesdeGitHubPages,
    leerDatos,
    guardarDatos
  };
})();