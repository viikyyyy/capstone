(function () {
  'use strict';

  const cfg = document.body.dataset;
  const el = (id) => document.getElementById(id);

  const NOMBRE_ROL = { medico: 'médico', admin: 'admin', auditor: 'auditor', paciente: 'paciente' };
  const ROLES = ['medico', 'admin', 'auditor'];
  const PERMISOS = ['Ver ficha clínica', 'Editar ficha clínica', 'Gestionar usuarios', 'Ver audit log'];
  const POR_PAGINA = 10;
  const PREFIJO_BORRADOR = 'amh_draft_';
  const CAMPOS_BORRADOR = ['u-pn', 'u-sn', 'u-ap', 'u-am', 'u-rut', 'u-correo', 'u-rol', 'u-estado']; // la contraseña no se guarda

  let usuarios = [];
  let seleccionado = null;
  let editando = null;      // índice del usuario en edición (null = nuevo)
  let porEliminar = null;
  let indiceMenu = null;
  let filtro = 'todos';
  let pagina = 1;

  const vacia = () => [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const copiar = (m) => m.map((fila) => fila.slice());
  let matriz = vacia();     // permisos que se están editando

  const tabla = el('tabla');
  const buscador = el('q');
  const popup = el('pop');

  // ---------- API ----------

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

  function armarUsuario(d, previo) {
    const u = {
      id: d.id,
      pn: d.pn, sn: d.sn, ap: d.ap, am: d.am,
      nombre: [d.pn, d.sn, d.ap, d.am].filter(Boolean).join(' '),
      rut: d.r,
      correo: d.m,
      rol: d.rol,
      activo: d.a,
      yo: d.yo,
    };
    if (previo && previo.permisos) u.permisos = previo.permisos;
    return u;
  }

  function reemplazar(viejo, nuevo) {
    usuarios[usuarios.indexOf(viejo)] = nuevo;
    if (seleccionado === viejo) seleccionado = nuevo;
  }

  // ---------- Utilidades ----------

  function escapar(s) {
    const mapa = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(s).replace(/[&<>"']/g, (c) => mapa[c]);
  }

  function normalizar(s) {
    return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  function avisar(msg) {
    const t = el('toast');
    t.textContent = msg;
    t.classList.add('on');
    setTimeout(() => t.classList.remove('on'), 2400);
  }

  function formatearRut(v) {
    const c = v.replace(/[^0-9kK]/g, '').toUpperCase().slice(0, 9);
    if (c.length < 2) return c;
    return c.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + '-' + c.slice(-1);
  }

  function rutValido(rut) {
    const c = rut.replace(/[.\-\s]/g, '').toUpperCase();
    if (!/^\d{7,8}[\dK]$/.test(c)) return false;
    let suma = 0;
    let factor = 2;
    for (let i = c.length - 2; i >= 0; i--) {
      suma += Number(c[i]) * factor;
      factor = factor === 7 ? 2 : factor + 1;
    }
    const dv = 11 - (suma % 11);
    return c.slice(-1) === (dv === 11 ? '0' : dv === 10 ? 'K' : String(dv));
  }

  function limpiarBorradores() {
    try {
      Object.keys(sessionStorage).forEach((k) => {
        if (k.indexOf(PREFIJO_BORRADOR) === 0) sessionStorage.removeItem(k);
      });
    } catch (e) { /* sin sessionStorage */ }
  }

  function cerrarSesion(motivo) {
    limpiarBorradores();
    try { sessionStorage.removeItem('amh_sess'); } catch (e) { /* nada */ }
    const ir = () => { location.href = cfg.login + (motivo ? '?motivo=' + motivo : ''); };
    fetch(cfg.logout, { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRFToken': cfg.csrf } }).then(ir, ir);
  }

  // ---------- Permisos ----------

  function permisosDe(u) {
    if (!u.permisos) u.permisos = copiar(vacia());
    return u.permisos;
  }

  function hayCambios() {
    return !!seleccionado && JSON.stringify(matriz) !== JSON.stringify(permisosDe(seleccionado));
  }

  function cargarMatriz() {
    matriz = copiar(seleccionado ? permisosDe(seleccionado) : vacia());
  }

  function actualizarBarraPermisos() {
    const sucio = hayCambios();
    el('b-perm-cancelar').disabled = !sucio;
    el('b-perm-guardar').disabled = !sucio;
    el('b-restablecer').disabled = !seleccionado;
    const nota = el('perm-nota');
    nota.textContent = sucio ? 'Tienes cambios sin guardar' : 'Sin cambios pendientes';
    nota.className = 'note' + (sucio ? ' dirty' : '');
  }

  // Devuelve el rol con más permisos marcados (o null si no hay ninguno)
  function rolDesdePermisos(perm) {
    let mejor = null;
    let max = 0;
    ['admin', 'auditor', 'medico'].forEach((rol) => {
      const col = ROLES.indexOf(rol);
      const total = perm.reduce((acc, fila) => acc + fila[col], 0);
      if (total > max) { max = total; mejor = rol; }
    });
    return mejor;
  }

  function dibujarPermisos() {
    const rolSel = seleccionado ? seleccionado.rol : null;
    const titulo = (r) => (r === 'medico' ? 'Médico' : r[0].toUpperCase() + r.slice(1));

    el('perm-head').innerHTML = '<tr><th>Permiso</th>' +
      ROLES.map((r) => `<th class="${r === rolSel ? 'sel' : ''}">${titulo(r)}</th>`).join('') + '</tr>';

    el('perm-body').innerHTML = matriz.map((fila, p) => {
      const celdas = fila.map((valor, c) => {
        const bloqueado = !seleccionado;
        return `<td class="${ROLES[c] === rolSel ? 'sel' : ''}">` +
          `<input type="checkbox" class="cb" data-p="${p}" data-c="${c}" ` +
          `${valor ? 'checked ' : ''}${bloqueado ? 'disabled ' : ''}` +
          `aria-label="${PERMISOS[p]} para ${ROLES[c]}"` +
          `${bloqueado ? ' title="Selecciona un usuario de la tabla"' : ''}></td>`;
      }).join('');
      return `<tr><td>${PERMISOS[p]}</td>${celdas}</tr>`;
    }).join('');

    el('perm-sub').innerHTML = seleccionado
      ? `Permisos de <span class="selinfo">${escapar(seleccionado.nombre)}</span> (rol actual: ${NOMBRE_ROL[seleccionado.rol]}). ` +
        'Marca casillas en la columna del rol que debe tener, guarda y usa «Actualizar roles».'
      : 'Selecciona un usuario de la tabla para ver y editar sus permisos.';
  }

  // ---------- Tabla de usuarios ----------

  function filtrados() {
    const texto = normalizar(buscador.value.trim());
    const textoRut = texto.replace(/[.\-\s]/g, '');

    return usuarios.filter((u) => {
      if (filtro === 'pacientes' && u.rol !== 'paciente') return false;
      if (filtro === 'personal' && u.rol === 'paciente') return false;
      if (!texto) return true;

      const ficha = normalizar(`${u.nombre} ${u.rut} ${u.correo} ${NOMBRE_ROL[u.rol]} ${u.activo ? 'activo' : 'inactivo'}`);
      if (ficha.indexOf(texto) > -1) return true;
      return textoRut && u.rut.replace(/[.\-]/g, '').toLowerCase().indexOf(textoRut) > -1;
    });
  }

  function dibujarTabla() {
    const lista = filtrados();
    const totalPaginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
    if (pagina > totalPaginas) pagina = totalPaginas;
    const visibles = lista.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

    tabla.innerHTML = visibles.length
      ? visibles.map((u) => {
          const i = usuarios.indexOf(u);
          const sel = u === seleccionado;
          return `<tr data-i="${i}" tabindex="0" class="${sel ? 'sel' : ''}" aria-selected="${sel}">` +
            `<td>${escapar(u.nombre)}</td>` +
            `<td class="nowrap">${escapar(u.rut)}</td>` +
            `<td>${escapar(u.correo)}</td>` +
            `<td><span class="pill r-${u.rol}">${NOMBRE_ROL[u.rol]}</span></td>` +
            `<td><span class="dot${u.activo ? '' : ' off'}">${u.activo ? 'Activo' : 'Inactivo'}</span></td>` +
            `<td class="ac"><button class="kebab" data-i="${i}" aria-label="Acciones de ${escapar(u.nombre)}">&#8943;</button></td>` +
            '</tr>';
        }).join('')
      : '<tr><td colspan="6" class="empty">No hay usuarios que coincidan con la búsqueda.</td></tr>';

    const desde = lista.length ? (pagina - 1) * POR_PAGINA + 1 : 0;
    const hasta = Math.min(pagina * POR_PAGINA, lista.length);
    let conteo;
    if (lista.length > POR_PAGINA) {
      conteo = `Mostrando ${desde}–${hasta} de ${lista.length}`;
      if (lista.length < usuarios.length) conteo += ` (filtrados de ${usuarios.length})`;
    } else {
      conteo = `${lista.length} de ${usuarios.length}`;
    }
    el('conteo').textContent = conteo + ' usuarios';

    el('paginador').hidden = totalPaginas <= 1;
    el('pg-info').textContent = `Página ${pagina} de ${totalPaginas}`;
    el('pg-ant').disabled = pagina <= 1;
    el('pg-sig').disabled = pagina >= totalPaginas;
  }

  function refrescar() {
    dibujarTabla();
    dibujarPermisos();
    actualizarBarraPermisos();
  }

  function seleccionar(i, desdeTeclado) {
    const u = usuarios[i];
    if (hayCambios() && seleccionado !== u) avisar('Cambios sin guardar descartados');
    seleccionado = seleccionado === u ? null : u;
    cargarMatriz();
    refrescar();
    if (desdeTeclado) {
      const fila = tabla.querySelector(`tr[data-i="${i}"]`);
      if (fila) fila.focus();
    }
  }

  tabla.addEventListener('keydown', (e) => {
    const fila = e.target.closest && e.target.closest('tr[data-i]');
    if (fila && e.target === fila && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      seleccionar(Number(fila.dataset.i), true);
    }
  });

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

  // ---------- Eventos de permisos ----------

  el('perm-body').addEventListener('change', (e) => {
    const cb = e.target;
    if (!cb.classList.contains('cb')) return;
    matriz[Number(cb.dataset.p)][Number(cb.dataset.c)] = cb.checked ? 1 : 0;
    actualizarBarraPermisos();
  });

  el('b-restablecer').onclick = () => { matriz = copiar(vacia()); dibujarPermisos(); actualizarBarraPermisos(); };

  el('b-perm-guardar').onclick = () => {
    if (!seleccionado) return;
    seleccionado.permisos = copiar(matriz);
    actualizarBarraPermisos();
    avisar('Permisos guardados');
  };

  el('b-perm-cancelar').onclick = () => {
    cargarMatriz();
    dibujarPermisos();
    actualizarBarraPermisos();
    avisar('Cambios cancelados');
  };

  el('b-roles').onclick = async () => {
    const pendientes = usuarios.filter((u) => {
      const rol = u.permisos ? rolDesdePermisos(u.permisos) : null;
      return rol && rol !== u.rol;
    });
    if (!pendientes.length) { avisar('No hay roles por actualizar'); return; }

    const resultados = await Promise.all(pendientes.map(async (u) => {
      try {
        const j = await api(cfg.api + u.id + '/', { rol: rolDesdePermisos(u.permisos) });
        return { u, nuevo: armarUsuario(j.usuario, u) };
      } catch (err) {
        return { u, error: err.message };
      }
    }));

    let ok = 0;
    let fallo = '';
    resultados.forEach((r) => {
      if (r.nuevo) { reemplazar(r.u, r.nuevo); ok++; }
      else if (!fallo) fallo = r.u.pn + ': ' + r.error;
    });
    dibujarTabla();
    dibujarPermisos();
    avisar(fallo || ok + (ok === 1 ? ' rol actualizado' : ' roles actualizados'));
  };

  // ---------- Formulario de usuario ----------

  const claveBorrador = () => PREFIJO_BORRADOR + 'usr_' + (editando == null ? 'nuevo' : usuarios[editando].id);

  function leerBorrador() {
    try { return JSON.parse(sessionStorage.getItem(claveBorrador())); } catch (e) { return null; }
  }
  function borrarBorrador() {
    try { sessionStorage.removeItem(claveBorrador()); } catch (e) { /* nada */ }
  }
  function guardarBorrador() {
    if (!el('d-usuario').open) return;
    const datos = {};
    CAMPOS_BORRADOR.forEach((k) => { datos[k] = el(k).value; });
    try { sessionStorage.setItem(claveBorrador(), JSON.stringify(datos)); } catch (e) { /* nada */ }
  }

  el('f-usuario').addEventListener('input', guardarBorrador);
  el('f-usuario').addEventListener('change', guardarBorrador);
  el('u-rut').addEventListener('input', (e) => { e.target.value = formatearRut(e.target.value); });
  el('u-descartar').onclick = () => { borrarBorrador(); abrirFormulario(editando, true); };

  function abrirFormulario(i, sinBorrador) {
    editando = i;
    el('f-usuario').reset();
    el('u-error').textContent = '';
    el('u-titulo').textContent = i == null ? 'Nuevo usuario' : 'Editar usuario';
    el('u-pw-ayuda').textContent = i == null
      ? 'Obligatoria para que pueda iniciar sesión (mín. 8 caracteres).'
      : 'Déjala vacía para no cambiar la contraseña.';

    if (i != null) {
      const u = usuarios[i];
      el('u-pn').value = u.pn;
      el('u-sn').value = u.sn;
      el('u-ap').value = u.ap;
      el('u-am').value = u.am;
      el('u-rut').value = u.rut;
      el('u-correo').value = u.correo;
      el('u-rol').value = u.rol;
      el('u-estado').value = u.activo;
    }

    const borrador = sinBorrador ? null : leerBorrador();
    if (borrador) CAMPOS_BORRADOR.forEach((k) => { if (borrador[k] != null) el(k).value = borrador[k]; });
    el('u-borrador').hidden = !borrador;

    if (!el('d-usuario').open) el('d-usuario').showModal();
  }

  el('b-nuevo').onclick = () => abrirFormulario(null);

  el('f-usuario').onsubmit = async (e) => {
    e.preventDefault();
    const valor = (id) => el(id).value.trim();
    const error = (msg) => { el('u-error').textContent = msg; };
    const rut = valor('u-rut');
    const correo = valor('u-correo').toLowerCase();
    const pw = el('u-pw').value;
    const previo = editando == null ? null : usuarios[editando];

    if (valor('u-pn').length < 2 || valor('u-ap').length < 2) return error('Ingresa el primer nombre y el apellido paterno.');
    if (!rutValido(rut)) return error('El RUT no es válido.');
    if (usuarios.some((u, i) => u.rut === formatearRut(rut) && i !== editando)) return error('Ese RUT ya está registrado.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) return error('Ingresa un correo válido.');
    if (usuarios.some((u, i) => u.correo === correo && i !== editando)) return error('Ese correo ya está registrado.');
    if (editando == null && pw.length < 8) return error('La contraseña debe tener al menos 8 caracteres.');

    const datos = {
      pn: valor('u-pn'), sn: valor('u-sn'), ap: valor('u-ap'), am: valor('u-am'),
      r: formatearRut(rut), m: correo,
      rol: el('u-rol').value, a: Number(el('u-estado').value),
    };
    if (pw) datos.pw = pw;

    const boton = el('f-usuario').querySelector('.sky');
    boton.disabled = true;
    try {
      const j = await api(previo ? cfg.api + previo.id + '/' : cfg.api, datos);
      const nuevo = armarUsuario(j.usuario, previo);
      if (previo) reemplazar(previo, nuevo);
      else { usuarios.unshift(nuevo); pagina = 1; }
      refrescar();
      borrarBorrador();
      el('d-usuario').close();
      avisar(previo ? 'Usuario actualizado' : 'Usuario creado');
    } catch (err) {
      error(err.message);
    } finally {
      boton.disabled = false;
    }
  };

  // ---------- Menú de acciones por fila ----------

  const cerrarPopup = () => { popup.hidden = true; };

  tabla.addEventListener('click', (e) => {
    const kebab = e.target.closest('.kebab');
    if (!kebab) {
      const fila = e.target.closest('tr[data-i]');
      if (fila) seleccionar(Number(fila.dataset.i), false);
      return;
    }
    e.stopPropagation();
    indiceMenu = Number(kebab.dataset.i);
    const u = usuarios[indiceMenu];
    popup.innerHTML = '<button data-a="e">Editar</button>' +
      `<button data-a="t">${u.activo ? 'Desactivar' : 'Activar'}</button>` +
      '<button class="del" data-a="d">Eliminar</button>';
    popup.hidden = false;

    const r = kebab.getBoundingClientRect();
    const w = popup.offsetWidth;
    const h = popup.offsetHeight;
    popup.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
    popup.style.top = (r.bottom + h + 12 > innerHeight ? r.top - h - 4 : r.bottom + 4) + 'px';
  });

  popup.addEventListener('click', async (e) => {
    const accion = e.target.dataset.a;
    if (!accion) return;
    cerrarPopup();
    const u = usuarios[indiceMenu];

    if (accion === 'e') {
      abrirFormulario(indiceMenu);
    } else if (accion === 't') {
      try {
        const j = await api(cfg.api + u.id + '/', { a: u.activo ? 0 : 1 });
        const nuevo = armarUsuario(j.usuario, u);
        reemplazar(u, nuevo);
        dibujarTabla();
        dibujarPermisos();
        avisar(nuevo.activo ? 'Usuario activado' : 'Usuario desactivado');
      } catch (err) {
        avisar(err.message);
      }
    } else {
      porEliminar = u;
      el('del-error').textContent = '';
      el('del-texto').textContent = `¿Eliminar a ${u.nombre}? Esta acción no se puede deshacer.`;
      el('d-eliminar').showModal();
    }
  });

  el('del-ok').onclick = async () => {
    const u = porEliminar;
    try {
      await api(cfg.api + u.id + '/eliminar/', {});
      usuarios = usuarios.filter((x) => x !== u);
      if (seleccionado === u) { seleccionado = null; cargarMatriz(); }
      refrescar();
      el('d-eliminar').close();
      avisar('Usuario eliminado');
    } catch (err) {
      el('del-error').textContent = err.message;
    }
  };

  // ---------- Diálogos, perfil y cierres de menús ----------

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

  document.addEventListener('click', () => { cerrarPopup(); cerrarMenuPerfil(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { cerrarPopup(); cerrarMenuPerfil(); } });
  addEventListener('scroll', cerrarPopup, true);
  addEventListener('resize', cerrarPopup);
  addEventListener('beforeunload', (e) => { if (hayCambios()) { e.preventDefault(); e.returnValue = ''; } });

  // ---------- Carga inicial ----------

  async function cargarUsuarios() {
    const j = await api(cfg.api);
    usuarios = j.usuarios.map((x) => armarUsuario(x));
    seleccionado = null;
    cargarMatriz();
    refrescar();
  }

  refrescar();
  cargarUsuarios().catch((err) => {
    tabla.innerHTML = `<tr><td colspan="6" class="empty">No se pudo cargar la lista: ${escapar(err.message)}</td></tr>`;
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

  function expirar() {
    if (saliendo) return;
    saliendo = true;
    cerrarSesion('inactividad');
  }

  ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'].forEach((ev) => {
    document.addEventListener(ev, alActividad, { passive: true });
  });
  setInterval(() => { if (Date.now() - ultimaActividad() >= LIMITE) expirar(); }, 5000);
  marcarActividad();
})();
