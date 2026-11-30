(function () {
  'use strict';

  const cfg = document.body.dataset;
  const el = (id) => document.getElementById(id);

  const NOMBRE_ACCION = {
    acceso: 'accedió', creacion: 'creó', modificacion: 'modificó',
    eliminacion: 'eliminó', exportacion: 'exportó',
  };
  const NOMBRE_ROL = { medico: 'médico', administrativo: 'administrativo', auditor: 'auditor', paciente: 'paciente' };
  const NOMBRE_ESTADO = { exitoso: 'Exitoso', fallido: 'Fallido', en_progreso: 'En progreso' };
  // Reutiliza los colores de las etiquetas de acción para el estado del respaldo
  const CLASE_ESTADO = { exitoso: 'acceso', fallido: 'eliminacion', en_progreso: 'exportacion' };
  const POR_PAGINA = 10;

  let registros = [];
  let total = 0;
  let filtro = 'todos';
  let pagina = 1;

  const tabla = el('tabla');
  const buscador = el('q');

  // ---------- Utilidades ----------

  async function api(url, cuerpo) {
    const resp = await fetch(url, {
      method: cuerpo ? 'POST' : 'GET',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRFToken': cfg.csrf },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
    let json = {};
    try { json = await resp.json(); } catch (e) { /* respuesta sin JSON */ }
    if (!resp.ok) throw new Error(json.error || 'Error ' + resp.status);
    return json;
  }

  function escapar(s) {
    const mapa = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(s).replace(/[&<>"']/g, (c) => mapa[c]);
  }

  function normalizar(s) {
    return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  function formatearFecha(f) {
    const d = new Date(f);
    const dos = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}`;
  }

  const enUltimas24h = (f) => Date.now() - new Date(f).getTime() <= 86400000;

  function avisar(msg) {
    const t = el('toast');
    t.textContent = msg;
    t.classList.add('on');
    setTimeout(() => t.classList.remove('on'), 2400);
  }

  function cerrarSesion(motivo) {
    try { sessionStorage.removeItem('amh_sess'); } catch (e) { /* nada */ }
    const ir = () => { location.href = cfg.login + (motivo ? '?motivo=' + motivo : ''); };
    fetch(cfg.logout, { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRFToken': cfg.csrf } }).then(ir, ir);
  }

  // ---------- Registro de auditoría ----------

  function filtrados() {
    const texto = normalizar(buscador.value.trim());
    return registros.filter((x) => {
      if (filtro === '24h' && !enUltimas24h(x.f)) return false;
      if (filtro !== 'todos' && filtro !== '24h' && x.a !== filtro) return false;
      return !texto || normalizar(`${x.u} ${x.r} ${NOMBRE_ACCION[x.a]}`).indexOf(texto) > -1;
    });
  }

  function dibujarTabla() {
    const lista = filtrados();
    const totalPaginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
    if (pagina > totalPaginas) pagina = totalPaginas;
    const visibles = lista.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

    tabla.innerHTML = visibles.length
      ? visibles.map((x) =>
          `<tr><td>${escapar(x.u)}<span class="rl">${escapar(NOMBRE_ROL[x.ro] || x.ro)}</span></td>` +
          `<td><span class="pill ${x.a}">${NOMBRE_ACCION[x.a]}</span></td>` +
          `<td>${escapar(x.r)}</td>` +
          `<td class="mono">${escapar(formatearFecha(x.f))}</td>` +
          `<td class="mono">${escapar(x.ip)}</td></tr>`
        ).join('')
      : '<tr><td colspan="5" class="empty">No hay registros que coincidan con la búsqueda.</td></tr>';

    const desde = lista.length ? (pagina - 1) * POR_PAGINA + 1 : 0;
    const hasta = Math.min(pagina * POR_PAGINA, lista.length);
    let conteo = lista.length > POR_PAGINA
      ? `Mostrando ${desde}–${hasta} de ${lista.length}`
      : `${lista.length} de ${registros.length}`;
    conteo += ' registros';
    if (total > registros.length) {
      conteo += ` (se muestran los ${registros.length} más recientes de ${total}; exporta para ver todos)`;
    }
    el('conteo').textContent = conteo;

    el('paginador').hidden = totalPaginas <= 1;
    el('pg-info').textContent = `Página ${pagina} de ${totalPaginas}`;
    el('pg-ant').disabled = pagina <= 1;
    el('pg-sig').disabled = pagina >= totalPaginas;
  }

  async function cargarRegistros() {
    const j = await api(cfg.api);
    registros = j.registros;
    total = j.total;
    dibujarTabla();
  }

  buscador.addEventListener('input', () => { pagina = 1; dibujarTabla(); });
  el('pg-ant').onclick = () => { if (pagina > 1) { pagina--; dibujarTabla(); } };
  el('pg-sig').onclick = () => { pagina++; dibujarTabla(); };

  el('filtros').addEventListener('click', (e) => {
    const boton = e.target.closest('button');
    if (!boton) return;
    filtro = boton.dataset.f;
    pagina = 1;
    el('filtros').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === boton));
    dibujarTabla();
  });

  el('b-exportar').onclick = () => {
    avisar('Generando exportación…');
    location.href = cfg.api + 'exportar/';
    setTimeout(cargarRegistros, 2500); // la exportación también queda registrada
  };

  // ---------- Respaldo en Azure ----------

  const dialogoRespaldo = el('d-respaldo');
  let temporizador = null;
  let vigilando = false;   // true mientras hay un respaldo en curso

  function mensajeRespaldo(texto, ok) {
    const m = el('rs-msg');
    m.textContent = texto || '';
    m.classList.toggle('ok', !!ok);
  }

  function formatearTamano(bytes) {
    const t = bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
    return t + ' respaldados';
  }

  async function cargarRespaldo() {
    const j = await api(cfg.respaldo);

    el('rs-info').textContent = j.configurado
      ? `Copia completa de la base de datos hacia ${j.destino}. Se hace sola cada ${j.cada_horas} horas. ` +
        'Los PDF se guardan directamente en Azure SQL y se verifican en cada respaldo.'
      : `Faltan parámetros de Azure por completar (${j.faltan.join(', ')}). Edita lifeguard_bup/azure_local.py.`;

    let auto = '';
    if (j.en_curso) {
      auto = 'Respaldando ahora…';
    } else {
      if (j.configurado && j.proxima) auto += `Próximo respaldo automático: ${formatearFecha(j.proxima)}. `;
      if (j.ultima) auto += `Último intento: ${formatearFecha(j.ultima)}.`;
    }
    el('rs-auto').textContent = auto;
    el('rs-probar').disabled = !j.configurado;

    el('rs-tabla').innerHTML = j.historial.length
      ? j.historial.map((h) => {
          const detalle = h.error || (h.estado === 'exitoso' && h.bytes ? formatearTamano(h.bytes) : '');
          const simulado = h.destino.indexOf('SIMUL') === 0 ? ' · simulación' : '';
          return `<tr><td class="mono">${escapar(formatearFecha(h.inicio))}</td>` +
            `<td><span class="pill ${CLASE_ESTADO[h.estado] || ''}">${escapar(NOMBRE_ESTADO[h.estado] || h.estado)}</span></td>` +
            `<td>${escapar(detalle + simulado)}</td></tr>`;
        }).join('')
      : '<tr><td colspan="3" class="empty">Aún no hay respaldos.</td></tr>';

    clearTimeout(temporizador);
    if (j.en_curso) {
      vigilando = true;
      if (dialogoRespaldo.open) temporizador = setTimeout(() => cargarRespaldo().catch(() => {}), 3000);
    } else if (vigilando) {
      vigilando = false;
      cargarRegistros(); // el respaldo terminado queda en el registro
    }
  }

  el('b-respaldo').onclick = () => {
    mensajeRespaldo('');
    dialogoRespaldo.showModal();
    cargarRespaldo().catch((err) => mensajeRespaldo(err.message));
  };
  dialogoRespaldo.addEventListener('close', () => clearTimeout(temporizador));

  el('rs-probar').onclick = async () => {
    mensajeRespaldo('Probando conexión…', true);
    try {
      const j = await api(cfg.respaldoProbar, {});
      mensajeRespaldo(j.mensaje, true);
    } catch (err) {
      mensajeRespaldo(err.message);
    }
  };

  // ---------- Diálogos y perfil ----------

  document.querySelectorAll('[data-close]').forEach((b) => {
    b.onclick = () => b.closest('dialog').close();
  });

  // Cierra el diálogo al hacer clic en el fondo (pero no al arrastrar desde dentro)
  document.querySelectorAll('dialog').forEach((d) => {
    let empezoFuera = false;
    const fuera = (e) => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    d.addEventListener('mousedown', (e) => { empezoFuera = fuera(e); });
    d.addEventListener('click', (e) => { if (empezoFuera && fuera(e)) d.close(); empezoFuera = false; });
  });

  const botonPerfil = el('b-perfil');
  const menuPerfil = el('menu');
  function cerrarMenuPerfil() {
    menuPerfil.hidden = true;
    botonPerfil.setAttribute('aria-expanded', 'false');
  }
  botonPerfil.onclick = (e) => {
    e.stopPropagation();
    menuPerfil.hidden = !menuPerfil.hidden;
    botonPerfil.setAttribute('aria-expanded', String(!menuPerfil.hidden));
  };
  el('b-salir').onclick = () => { cerrarMenuPerfil(); cerrarSesion(); };
  document.addEventListener('click', cerrarMenuPerfil);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cerrarMenuPerfil(); });

  // ---------- Carga inicial ----------

  dibujarTabla();
  cargarRegistros().catch((err) => {
    tabla.innerHTML = `<tr><td colspan="5" class="empty">No se pudo cargar el registro: ${escapar(err.message)}</td></tr>`;
  });

  // ---------- Cierre por inactividad (8 min) ----------

  const LIMITE = 8 * 60 * 1000;
  const LATIDO = 60 * 1000;
  const CLAVE_ACTIVIDAD = 'amh_act';
  let ultima = Date.now();
  let ultimoLatido = 0;
  let saliendo = false;

  function marcarActividad() {
    ultima = Date.now();
    try { localStorage.setItem(CLAVE_ACTIVIDAD, String(ultima)); } catch (e) { /* nada */ }
  }

  // Considera también la actividad en otras pestañas del portal
  function ultimaActividad() {
    let v = ultima;
    try { v = Math.max(v, Number(localStorage.getItem(CLAVE_ACTIVIDAD)) || 0); } catch (e) { /* nada */ }
    return v;
  }

  function expirar() {
    if (saliendo) return;
    saliendo = true;
    cerrarSesion('inactividad');
  }

  function alActividad() {
    const ahora = Date.now();
    if (ahora - ultima < 1000) return;
    marcarActividad();
    // Avisa al servidor como máximo una vez por minuto para mantener viva su sesión
    if (ahora - ultimoLatido > LATIDO) {
      ultimoLatido = ahora;
      fetch(cfg.ping, { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRFToken': cfg.csrf } })
        .then((r) => { if (r.redirected) expirar(); })
        .catch(() => {});
    }
  }

  ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'].forEach((ev) => {
    document.addEventListener(ev, alActividad, { passive: true });
  });
  setInterval(() => { if (Date.now() - ultimaActividad() >= LIMITE) expirar(); }, 5000);
  marcarActividad();
})();
