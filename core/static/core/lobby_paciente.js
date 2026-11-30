(function () {
  'use strict';

  const cfg = document.body.dataset;
  const porId = (id) => document.getElementById(id);

  let datos = null; // respuesta de api_mi_resumen: { usuario, paciente, fichas }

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

  // Todo se arma con textContent (nunca innerHTML): los textos clínicos no pueden inyectar HTML
  function crear(etiqueta, clase, texto) {
    const e = document.createElement(etiqueta);
    if (clase) e.className = clase;
    if (texto != null) e.textContent = texto;
    return e;
  }

  function formatearFecha(iso) {
    if (!iso) return '—';
    const p = iso.split('-');
    return p.length === 3 ? `${p[2]}-${p[1]}-${p[0]}` : iso;
  }

  function tamano(n) {
    if (n == null) return '';
    return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  }

  function cerrarSesion(motivo) {
    const ir = () => { location.href = cfg.login + (motivo ? '?motivo=' + motivo : ''); };
    fetch(cfg.logout, { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRFToken': cfg.csrf } }).then(ir, ir);
  }

  // ---------- Piezas de la pantalla ----------

  function agregarDato(lista, titulo, valor) {
    const caja = crear('div');
    caja.appendChild(crear('dt', null, titulo));
    caja.appendChild(crear('dd', null, valor || '—'));
    lista.appendChild(caja);
  }

  function agregarBloque(padre, titulo, valor) {
    if (!valor) return;
    const caja = crear('div');
    caja.appendChild(crear('h3', null, titulo));
    caja.appendChild(crear('p', null, valor));
    padre.appendChild(caja);
  }

  function itemArchivo(a) {
    const enlace = crear('a');
    enlace.href = a.url;
    enlace.appendChild(crear('span', null, a.nombre));
    enlace.appendChild(crear('small', null, [a.tipo, tamano(a.tamano), formatearFecha(a.fecha)].filter(Boolean).join(' · ')));
    const li = crear('li');
    li.appendChild(enlace);
    return li;
  }

  function dibujar() {
    const usuario = datos.usuario;
    const paciente = datos.paciente;
    const fichas = datos.fichas;
    const lista = porId('datos');
    const listaFichas = porId('lista-fichas');
    const listaArchivos = porId('lista-archivos');
    const todosLosArchivos = [];

    lista.textContent = '';
    listaFichas.textContent = '';
    listaArchivos.textContent = '';
    porId('saludo').textContent = 'Hola, ' + usuario.nombre;

    agregarDato(lista, 'RUT', usuario.rut);
    agregarDato(lista, 'Correo', usuario.correo);
    agregarDato(lista, 'Teléfono', usuario.fono ? '+' + usuario.fono : '');

    // Cuenta sin ficha de paciente asociada
    if (!paciente) {
      porId('subtitulo').textContent = 'Tu cuenta está activa.';
      listaFichas.appendChild(crear('p', 'empty', 'Usted no ha tenido registros últimamente.'));
      listaArchivos.appendChild(crear('p', 'empty', 'Aún no tienes archivos.'));
      return;
    }

    porId('subtitulo').textContent = 'Esto es lo que el hospital tiene registrado a tu nombre.';
    agregarDato(lista, 'Fecha de nacimiento', paciente.fecha_nacimiento ? formatearFecha(paciente.fecha_nacimiento) : '');
    agregarDato(lista, 'Previsión', paciente.prevision);

    if (!fichas.length) {
      listaFichas.appendChild(crear('p', 'empty', 'Usted no ha tenido registros últimamente.'));
    }

    fichas.forEach((f, i) => {
      const detalle = crear('details', 'ficha');
      const resumen = crear('summary');
      const cuerpo = crear('div', 'fb');
      if (i === 0) detalle.open = true; // la más reciente viene abierta

      resumen.appendChild(crear('span', null, f.diagnostico || f.motivo || 'Atención'));
      resumen.appendChild(crear('span', 'muted', formatearFecha(f.fecha)));
      detalle.appendChild(resumen);

      agregarBloque(cuerpo, 'Médico tratante', f.medico);
      agregarBloque(cuerpo, 'Motivo de consulta', f.motivo);
      agregarBloque(cuerpo, 'Diagnóstico', f.diagnostico);
      agregarBloque(cuerpo, 'Tratamiento', f.tratamiento);
      agregarBloque(cuerpo, 'Observaciones', f.observaciones);

      if (f.archivos.length) {
        const caja = crear('div');
        const ul = crear('ul', 'files');
        caja.appendChild(crear('h3', null, 'Archivos adjuntos'));
        f.archivos.forEach((a) => { ul.appendChild(itemArchivo(a)); todosLosArchivos.push(a); });
        caja.appendChild(ul);
        cuerpo.appendChild(caja);
      }

      detalle.appendChild(cuerpo);
      listaFichas.appendChild(detalle);
    });

    if (!todosLosArchivos.length) {
      listaArchivos.appendChild(crear('p', 'empty', 'Aún no tienes archivos.'));
    } else {
      const ul = crear('ul', 'files');
      todosLosArchivos.forEach((a) => ul.appendChild(itemArchivo(a)));
      listaArchivos.appendChild(ul);
    }
  }

  // ---------- Perfil ----------

  document.querySelectorAll('[data-close]').forEach((b) => {
    b.onclick = () => b.closest('dialog').close();
  });
  document.querySelectorAll('dialog').forEach((d) => {
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  });

  porId('b-perfil').onclick = () => {
    if (!datos) return;
    porId('p-nombre').textContent = datos.usuario.nombre;
    porId('p-correo').value = datos.usuario.correo;
    porId('p-fono').value = datos.usuario.fono ? '+' + datos.usuario.fono : '';
    porId('p-error').textContent = '';
    porId('d-perfil').showModal();
  };

  porId('f-perfil').onsubmit = async (e) => {
    e.preventDefault();
    porId('p-error').textContent = '';
    try {
      const j = await api(cfg.perfil, {
        m: porId('p-correo').value.trim(),
        fo: porId('p-fono').value.trim(),
      });
      datos.usuario.correo = j.correo;
      datos.usuario.fono = j.fono;
      dibujar();
      porId('d-perfil').close();
    } catch (err) {
      porId('p-error').textContent = err.message;
    }
  };

  porId('b-salir').onclick = () => cerrarSesion();

  // ---------- Carga inicial ----------

  api(cfg.resumen)
    .then((j) => { datos = j; dibujar(); })
    .catch((err) => { porId('subtitulo').textContent = 'No se pudo cargar tu información: ' + err.message; });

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
