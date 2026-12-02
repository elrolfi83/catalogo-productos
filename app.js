/**
 * app.js
 * Lógica principal del Catálogo de Productos y del doble nivel de guardado:
 *
 * NIVEL 1 - Guardado local automático (borrador en localStorage):
 *   Cada vez que agregás, editás, borrás o cambiás el stock de un producto,
 *   se guarda SOLO el borrador en localStorage bajo CLAVE_BORRADOR.
 *   Nunca copiamos ahí los datos leídos del servidor si no hubo cambios.
 *   No genera commits en GitHub.
 *
 * NIVEL 2 - Guardado en servidor (manual con el botón "Guardar (git)"):
 *   ÚNICAMENTE al hacer clic en "Guardar (git)" se sube el JSON a GitHub.
 *   Si sale bien: se actualiza el sha y se borra CLAVE_BORRADOR del localStorage.
 *   Si falla: el borrador se conserva intacto en localStorage.
 */

(function () {
  // Claves de localStorage separadas para que "Olvidar token" no borre ni la config ni el borrador
  const CLAVE_CONFIG = 'catalogo_git_config_v1';
  const CLAVE_TOKEN = 'catalogo_git_token_v1';
  const CLAVE_BORRADOR = 'catalogo_git_borrador_v1';

  // Estado en memoria de la aplicación
  let config = cargarConfiguracion();
  let productos = [];
  let shaActual = null;          // SHA del archivo en GitHub (null si aún no existe)
  let hayCambiosSinSubir = false;
  let estaSubiendo = false;
  let reintentarGuardarTrasConfig = false;

  // Referencias a elementos del DOM
  const indicadorEstado = document.getElementById('indicadorEstado');
  const btnGuardarGit = document.getElementById('btnGuardarGit');
  const btnAbrirConfig = document.getElementById('btnAbrirConfig');
  const avisoModoLectura = document.getElementById('avisoModoLectura');
  const avisoError = document.getElementById('avisoError');
  const textoError = document.getElementById('textoError');
  const btnRecargarServidor = document.getElementById('btnRecargarServidor');

  const inputBuscador = document.getElementById('inputBuscador');
  const selectCategoria = document.getElementById('selectCategoria');
  const btnNuevoProducto = document.getElementById('btnNuevoProducto');
  const cuerpoTabla = document.getElementById('cuerpoTabla');

  // KPIs
  const kpiTotalProductos = document.getElementById('kpiTotalProductos');
  const kpiTotalStock = document.getElementById('kpiTotalStock');
  const kpiSinStock = document.getElementById('kpiSinStock');
  const kpiValorTotal = document.getElementById('kpiValorTotal');

  // Modal Producto
  const modalProducto = document.getElementById('modalProducto');
  const formProducto = document.getElementById('formProducto');
  const tituloModalProducto = document.getElementById('tituloModalProducto');
  const campoId = document.getElementById('campoId');
  const campoNombre = document.getElementById('campoNombre');
  const campoCategoria = document.getElementById('campoCategoria');
  const listaCategorias = document.getElementById('listaCategorias');
  const campoPrecio = document.getElementById('campoPrecio');
  const campoStock = document.getElementById('campoStock');
  const errorFormProducto = document.getElementById('errorFormProducto');

  // Modal Configuración
  const modalConfig = document.getElementById('modalConfig');
  const formConfig = document.getElementById('formConfig');
  const motivoConfig = document.getElementById('motivoConfig');
  const cfgUsuario = document.getElementById('cfgUsuario');
  const cfgRepo = document.getElementById('cfgRepo');
  const cfgRama = document.getElementById('cfgRama');
  const cfgRuta = document.getElementById('cfgRuta');
  const cfgToken = document.getElementById('cfgToken');
  const estadoTokenTexto = document.getElementById('estadoTokenTexto');
  const btnOlvidarToken = document.getElementById('btnOlvidarToken');

  // Modal Borrador
  const modalBorrador = document.getElementById('modalBorrador');
  const btnRecuperarBorrador = document.getElementById('btnRecuperarBorrador');
  const btnDescartarBorrador = document.getElementById('btnDescartarBorrador');

  /* =========================================================
     1. CONFIGURACIÓN, TOKEN Y BORRADOR (localStorage)
     ========================================================= */

  function cargarConfiguracion() {
    const deducido = GitHubAPI.deducirDesdeGitHubPages();
    const defecto = {
      usuario: deducido.usuario,
      repo: deducido.repo,
      rama: 'data',
      ruta: 'data/datos.json'
    };

    try {
      const guardado = JSON.parse(localStorage.getItem(CLAVE_CONFIG) || 'null');
      if (!guardado) return defecto;
      return {
        usuario: guardado.usuario || defecto.usuario,
        repo: guardado.repo || defecto.repo,
        rama: guardado.rama || 'data',
        ruta: guardado.ruta || 'data/datos.json'
      };
    } catch (_) {
      return defecto;
    }
  }

  function guardarConfiguracionLocal(nuevaConfig) {
    config = nuevaConfig;
    localStorage.setItem(CLAVE_CONFIG, JSON.stringify(config));
  }

  function obtenerToken() {
    return localStorage.getItem(CLAVE_TOKEN) || '';
  }

  function guardarToken(token) {
    if (token) {
      localStorage.setItem(CLAVE_TOKEN, token);
    }
  }

  function olvidarToken() {
    // Borra ÚNICAMENTE el token, dejando intactos la configuración y cualquier borrador
    localStorage.removeItem(CLAVE_TOKEN);
    actualizarAvisoModoLectura();
    if (!hayCambiosSinSubir) {
      mostrarEstado('Modo lectura', 'estado-lectura');
    }
  }

  function leerBorradorLocal() {
    try {
      const texto = localStorage.getItem(CLAVE_BORRADOR);
      if (!texto) return null;
      const datos = JSON.parse(texto);
      return Array.isArray(datos) ? datos : null;
    } catch (_) {
      return null;
    }
  }

  function guardarBorradorLocal(listaProductos) {
    // Solo se llama cuando el usuario realiza un cambio local
    localStorage.setItem(CLAVE_BORRADOR, JSON.stringify(listaProductos));
    hayCambiosSinSubir = true;
    actualizarEstadoBotonGuardar();
    mostrarEstado('Cambios guardados en este equipo', 'estado-borrador');
  }

  function limpiarBorradorLocal() {
    localStorage.removeItem(CLAVE_BORRADOR);
    hayCambiosSinSubir = false;
    actualizarEstadoBotonGuardar();
  }

  function configuracionCompleta() {
    return Boolean(config.usuario && config.repo && config.rama && config.ruta);
  }

  /* =========================================================
     2. INDICADORES VISUALES Y AVISOS
     ========================================================= */

  function mostrarEstado(texto, clase) {
    indicadorEstado.textContent = texto;
    indicadorEstado.className = `estado-badge ${clase}`;
  }

  function actualizarAvisoModoLectura() {
    const tieneToken = Boolean(obtenerToken());
    avisoModoLectura.classList.toggle('oculto', tieneToken);
  }

  function mostrarError(mensaje, ofrecerRecarga = false) {
    textoError.textContent = mensaje;
    btnRecargarServidor.classList.toggle('oculto', !ofrecerRecarga);
    avisoError.classList.remove('oculto');
  }

  function ocultarError() {
    avisoError.classList.add('oculto');
    btnRecargarServidor.classList.add('oculto');
  }

  function actualizarEstadoBotonGuardar() {
    btnGuardarGit.disabled = estaSubiendo;
    btnGuardarGit.textContent = estaSubiendo ? 'Subiendo…' : 'Guardar (git)';
    btnGuardarGit.classList.toggle('btn-destacado', hayCambiosSinSubir && !estaSubiendo);
    btnGuardarGit.classList.toggle('btn-primario', !hayCambiosSinSubir || estaSubiendo);
  }

  function horaActualHHMM() {
    const ahora = new Date();
    const h = String(ahora.getHours()).padStart(2, '0');
    const m = String(ahora.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  }

  /* =========================================================
     3. CARGA INICIAL Y GUARDADO EN GITHUB
     ========================================================= */

  async function inicializar() {
    actualizarAvisoModoLectura();
    actualizarEstadoBotonGuardar();

    // 1. Cargamos los datos desde el servidor (siempre por API de GitHub)
    await cargarDesdeServidor();

    // 2. Si existe un borrador en localStorage, preguntamos si se recupera o se descarta
    const borrador = leerBorradorLocal();
    if (borrador !== null) {
      modalBorrador.showModal();
    }
  }

  async function cargarDesdeServidor() {
    ocultarError();

    if (!configuracionCompleta()) {
      productos = [];
      shaActual = null;
      renderizarTodo();
      mostrarEstado('Falta configuración', 'estado-error');
      mostrarError('No se pudo deducir el usuario y repositorio desde la URL. Abrí Configuración o tocá "Guardar (git)" para completarlos.');
      return;
    }

    mostrarEstado('Cargando…', 'estado-neutro');
    const token = obtenerToken();

    try {
      const resultado = await GitHubAPI.leerDatos(config, token);
      // Aceptamos tanto un array directo como un objeto { productos: [...] }
      productos = Array.isArray(resultado.datos)
        ? resultado.datos
        : (Array.isArray(resultado.datos.productos) ? resultado.datos.productos : []);
      shaActual = resultado.sha;

      renderizarTodo();

      if (hayCambiosSinSubir) {
        mostrarEstado('Cambios guardados en este equipo', 'estado-borrador');
      } else if (!token) {
        mostrarEstado('Modo lectura', 'estado-lectura');
      } else {
        mostrarEstado('Sincronizado con GitHub', 'estado-neutro');
      }
    } catch (err) {
      productos = [];
      shaActual = null;
      renderizarTodo();

      if (err.status === 404) {
        mostrarEstado('Error 404', 'estado-error');
        mostrarError(
          'Error 404: No se encontró el archivo o la configuración es incorrecta. Si el archivo data/datos.json todavía no existe en la rama, se creará automáticamente la primera vez que toques "Guardar (git)".'
        );
      } else {
        mostrarEstado('Error al cargar', 'estado-error');
        mostrarError(err.message);
      }
    }
  }

  async function subirAGitHub() {
    ocultarError();
    const token = obtenerToken();

    // El panel de configuración se abre automáticamente solo si falta algún dato o el token
    if (!configuracionCompleta() || !token) {
      reintentarGuardarTrasConfig = true;
      const motivo = !configuracionCompleta()
        ? 'Completá el usuario, repositorio, rama y ruta para poder guardar en GitHub.'
        : 'Cargá tu token de GitHub para poder subir los cambios.';
      abrirModalConfig(motivo);
      return;
    }

    estaSubiendo = true;
    actualizarEstadoBotonGuardar();
    mostrarEstado('Subiendo…', 'estado-neutro');

    try {
      const { nuevoSha } = await GitHubAPI.guardarDatos(config, token, productos, shaActual);

      // Actualizamos el sha para futuras subidas y borramos el borrador local
      shaActual = nuevoSha;
      limpiarBorradorLocal();

      mostrarEstado(`Subido a las ${horaActualHHMM()}`, 'estado-subido');
    } catch (err) {
      // Ante cualquier error al subir, el borrador se conserva intacto en localStorage
      if (err.status === 409) {
        mostrarEstado('Conflicto (409)', 'estado-error');
        mostrarError(err.message, true);
      } else {
        mostrarEstado(`Error (${err.status || 'red'})`, 'estado-error');
        mostrarError(err.message, false);

        // Si el commit falló por credenciales o configuración (401, 403, 404), abrimos el panel
        if (err.status === 401 || err.status === 403 || err.status === 404) {
          reintentarGuardarTrasConfig = false;
          abrirModalConfig(err.message);
        }
      }
    } finally {
      estaSubiendo = false;
      actualizarEstadoBotonGuardar();
    }
  }

  /* =========================================================
     4. RENDERIZADO DEL CATÁLOGO Y BUSCADOR
     ========================================================= */

  function renderizarTodo() {
    actualizarKPIs();
    actualizarSelectorCategorias();
    renderizarTabla();
  }

  function actualizarKPIs() {
    const totalProductos = productos.length;
    const totalStock = productos.reduce((acc, p) => acc + Number(p.stock || 0), 0);
    const sinStock = productos.filter((p) => Number(p.stock || 0) === 0).length;
    const valorTotal = productos.reduce(
      (acc, p) => acc + Number(p.precio || 0) * Number(p.stock || 0),
      0
    );

    kpiTotalProductos.textContent = totalProductos.toLocaleString('es-AR');
    kpiTotalStock.textContent = totalStock.toLocaleString('es-AR');
    kpiSinStock.textContent = sinStock.toLocaleString('es-AR');
    kpiValorTotal.textContent = formatearPrecio(valorTotal);
  }

  function actualizarSelectorCategorias() {
    const seleccionPrevia = selectCategoria.value;
    const categoriasUnicas = [...new Set(productos.map((p) => (p.categoria || '').trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'es'));

    selectCategoria.innerHTML = '<option value="">Todas las categorías</option>' +
      categoriasUnicas.map((cat) => `<option value="${escaparHtml(cat)}">${escaparHtml(cat)}</option>`).join('');

    if (categoriasUnicas.includes(seleccionPrevia)) {
      selectCategoria.value = seleccionPrevia;
    }

    // También alimentamos el autocompletado del formulario
    listaCategorias.innerHTML = categoriasUnicas
      .map((cat) => `<option value="${escaparHtml(cat)}"></option>`)
      .join('');
  }

  function renderizarTabla() {
    const consulta = inputBuscador.value.trim().toLowerCase();
    const categoriaFiltro = selectCategoria.value;

    const filtrados = productos.filter((p) => {
      const coincideTexto =
        !consulta ||
        String(p.nombre || '').toLowerCase().includes(consulta) ||
        String(p.categoria || '').toLowerCase().includes(consulta);
      const coincideCategoria = !categoriaFiltro || p.categoria === categoriaFiltro;
      return coincideTexto && coincideCategoria;
    });

    if (filtrados.length === 0) {
      cuerpoTabla.innerHTML = `
        <tr>
          <td colspan="5" class="estado-vacio">
            ${productos.length === 0
              ? 'No hay productos cargados todavía. Tocá "+ Nuevo producto" para empezar.'
              : 'No se encontraron productos que coincidan con tu búsqueda.'}
          </td>
        </tr>`;
      return;
    }

    cuerpoTabla.innerHTML = filtrados.map((p) => {
      const stockNum = Number(p.stock || 0);
      const claseStock = stockNum === 0 ? 'stock-cero' : (stockNum <= 5 ? 'stock-bajo' : '');

      return `
        <tr>
          <td><strong>${escaparHtml(p.nombre)}</strong></td>
          <td><span class="etiqueta-categoria">${escaparHtml(p.categoria)}</span></td>
          <td class="texto-derecha">${formatearPrecio(p.precio)}</td>
          <td class="texto-centro">
            <div class="control-stock">
              <button type="button" class="btn btn-secundario btn-chico" data-accion="restar" data-id="${escaparHtml(p.id)}" aria-label="Restar stock">−</button>
              <span class="stock-badge ${claseStock}">${stockNum}</span>
              <button type="button" class="btn btn-secundario btn-chico" data-accion="sumar" data-id="${escaparHtml(p.id)}" aria-label="Sumar stock">+</button>
            </div>
          </td>
          <td class="texto-derecha">
            <div class="acciones-fila">
              <button type="button" class="btn btn-secundario btn-chico" data-accion="editar" data-id="${escaparHtml(p.id)}">Editar</button>
              <button type="button" class="btn btn-peligro btn-chico" data-accion="eliminar" data-id="${escaparHtml(p.id)}">Eliminar</button>
            </div>
          </td>
        </tr>`;
    }).join('');
  }

  /* =========================================================
     5. OPERACIONES CRUD (solo modifican borrador local)
     ========================================================= */

  function abrirModalNuevo() {
    tituloModalProducto.textContent = 'Nuevo producto';
    campoId.value = '';
    formProducto.reset();
    errorFormProducto.classList.add('oculto');
    modalProducto.showModal();
    campoNombre.focus();
  }

  function abrirModalEditar(id) {
    const prod = productos.find((p) => p.id === id);
    if (!prod) return;

    tituloModalProducto.textContent = 'Editar producto';
    campoId.value = prod.id;
    campoNombre.value = prod.nombre;
    campoCategoria.value = prod.categoria;
    campoPrecio.value = prod.precio;
    campoStock.value = prod.stock;
    errorFormProducto.classList.add('oculto');
    modalProducto.showModal();
    campoNombre.focus();
  }

  function ajustarStock(id, delta) {
    const prod = productos.find((p) => p.id === id);
    if (!prod) return;

    const nuevoStock = Math.max(0, Number(prod.stock || 0) + delta);
    if (nuevoStock === Number(prod.stock || 0)) return;

    prod.stock = nuevoStock;
    guardarBorradorLocal(productos);
    renderizarTodo();
  }

  function eliminarProducto(id) {
    const prod = productos.find((p) => p.id === id);
    if (!prod) return;

    productos = productos.filter((p) => p.id !== id);
    guardarBorradorLocal(productos);
    renderizarTodo();
  }

  formProducto.addEventListener('submit', (e) => {
    e.preventDefault();
    errorFormProducto.classList.add('oculto');

    const id = campoId.value.trim();
    const nombre = campoNombre.value.trim();
    const categoria = campoCategoria.value.trim();
    const precio = parseFloat(campoPrecio.value);
    const stock = parseInt(campoStock.value, 10);

    if (!nombre || !categoria) {
      errorFormProducto.textContent = 'Completá el nombre y la categoría del producto.';
      errorFormProducto.classList.remove('oculto');
      return;
    }
    if (isNaN(precio) || precio < 0) {
      errorFormProducto.textContent = 'Ingresá un precio válido (0 o mayor).';
      errorFormProducto.classList.remove('oculto');
      return;
    }
    if (isNaN(stock) || stock < 0) {
      errorFormProducto.textContent = 'Ingresá un stock válido (número entero mayor o igual a 0).';
      errorFormProducto.classList.remove('oculto');
      return;
    }

    if (id) {
      const idx = productos.findIndex((p) => p.id === id);
      if (idx !== -1) {
        productos[idx] = { id, nombre, categoria, precio, stock };
      }
    } else {
      productos.unshift({
        id: 'prod-' + Date.now(),
        nombre,
        categoria,
        precio,
        stock
      });
    }

    guardarBorradorLocal(productos);
    renderizarTodo();
    modalProducto.close();
  });

  /* =========================================================
     6. PANEL DE CONFIGURACIÓN Y EVENTOS
     ========================================================= */

  function abrirModalConfig(mensajeMotivo = '') {
    cfgUsuario.value = config.usuario;
    cfgRepo.value = config.repo;
    cfgRama.value = config.rama;
    cfgRuta.value = config.ruta;
    // El token NUNCA se muestra completo en el campo
    cfgToken.value = '';

    const tieneToken = Boolean(obtenerToken());
    estadoTokenTexto.textContent = tieneToken
      ? 'Ya hay un token guardado en este equipo. Dejá este campo vacío para conservarlo o pegá uno nuevo para reemplazarlo.'
      : 'No hay ningún token guardado (estás en modo lectura).';
    btnOlvidarToken.disabled = !tieneToken;

    if (mensajeMotivo) {
      motivoConfig.textContent = mensajeMotivo;
      motivoConfig.classList.remove('oculto');
    } else {
      motivoConfig.classList.add('oculto');
    }

    modalConfig.showModal();
  }

  formConfig.addEventListener('submit', async (e) => {
    e.preventDefault();

    const nuevaConfig = {
      usuario: cfgUsuario.value.trim(),
      repo: cfgRepo.value.trim(),
      rama: cfgRama.value.trim() || 'data',
      ruta: cfgRuta.value.trim() || 'data/datos.json'
    };

    const nuevoToken = cfgToken.value.trim();
    const cambioRepoORuta =
      nuevaConfig.usuario !== config.usuario ||
      nuevaConfig.repo !== config.repo ||
      nuevaConfig.rama !== config.rama ||
      nuevaConfig.ruta !== config.ruta;

    guardarConfiguracionLocal(nuevaConfig);
    if (nuevoToken) {
      guardarToken(nuevoToken);
    }

    actualizarAvisoModoLectura();
    modalConfig.close();

    if (reintentarGuardarTrasConfig) {
      reintentarGuardarTrasConfig = false;
      await subirAGitHub();
    } else if (cambioRepoORuta) {
      await cargarDesdeServidor();
    } else if (!hayCambiosSinSubir && obtenerToken()) {
      mostrarEstado('Token guardado', 'estado-neutro');
    }
  });

  btnOlvidarToken.addEventListener('click', () => {
    olvidarToken();
    cfgToken.value = '';
    estadoTokenTexto.textContent = 'Token eliminado de este equipo. Tus datos no fueron borrados.';
    btnOlvidarToken.disabled = true;
  });

  // Eventos de recuperación / descarte de borrador al abrir la página
  btnRecuperarBorrador.addEventListener('click', () => {
    const borrador = leerBorradorLocal();
    if (borrador !== null) {
      productos = borrador;
      hayCambiosSinSubir = true;
      actualizarEstadoBotonGuardar();
      mostrarEstado('Cambios guardados en este equipo', 'estado-borrador');
      renderizarTodo();
    }
    modalBorrador.close();
  });

  btnDescartarBorrador.addEventListener('click', () => {
    limpiarBorradorLocal();
    mostrarEstado(obtenerToken() ? 'Sincronizado con GitHub' : 'Modo lectura', obtenerToken() ? 'estado-neutro' : 'estado-lectura');
    modalBorrador.close();
  });

  // Eventos principales de la interfaz
  btnGuardarGit.addEventListener('click', subirAGitHub);
  btnAbrirConfig.addEventListener('click', () => {
    reintentarGuardarTrasConfig = false;
    abrirModalConfig();
  });
  btnRecargarServidor.addEventListener('click', async () => {
    limpiarBorradorLocal();
    await cargarDesdeServidor();
  });
  btnNuevoProducto.addEventListener('click', abrirModalNuevo);
  inputBuscador.addEventListener('input', renderizarTabla);
  selectCategoria.addEventListener('change', renderizarTabla);

  // Delegación de eventos para los botones dentro de la tabla
  cuerpoTabla.addEventListener('click', (e) => {
    const boton = e.target.closest('button[data-accion]');
    if (!boton) return;

    const { accion, id } = boton.dataset;
    if (accion === 'sumar') ajustarStock(id, 1);
    else if (accion === 'restar') ajustarStock(id, -1);
    else if (accion === 'editar') abrirModalEditar(id);
    else if (accion === 'eliminar') eliminarProducto(id);
  });

  // Cierre de modales
  document.getElementById('btnCerrarModalProducto').addEventListener('click', () => modalProducto.close());
  document.getElementById('btnCancelarProducto').addEventListener('click', () => modalProducto.close());
  document.getElementById('btnCerrarModalConfig').addEventListener('click', () => {
    reintentarGuardarTrasConfig = false;
    modalConfig.close();
  });
  document.getElementById('btnCancelarConfig').addEventListener('click', () => {
    reintentarGuardarTrasConfig = false;
    modalConfig.close();
  });

  // Aviso al cerrar o recargar la pestaña si hay un borrador sin subir
  window.addEventListener('beforeunload', (e) => {
    if (hayCambiosSinSubir) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  /* =========================================================
     7. UTILIDADES
     ========================================================= */

  function formatearPrecio(valor) {
    return '$' + Number(valor || 0).toLocaleString('es-AR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function escaparHtml(texto) {
    const div = document.createElement('div');
    div.textContent = String(texto ?? '');
    return div.innerHTML;
  }

  // Arranque de la aplicación
  inicializar();
})();