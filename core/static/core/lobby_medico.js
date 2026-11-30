(function () {
  'use strict';

  const cfg = document.body.dataset;
  const el = (id) => document.getElementById(id);

  const PREVISIONES = ['Fonasa', 'Isapre', 'Particular', 'Otra'];
  const REGEX_NOMBRE = /^[\p{L}\s'.-]+$/u;
  const EXT_PERMITIDAS = /\.(pdf|png|jpe?g|webp|docx?|txt)$/i;
  const MAX_BYTES = 10485760; // 10 MB
  const CLAVE_BORRADOR = 'amh_borrador_v1';
  const CLAVE_LEGADO = 'amh_pacientes'; // datos que antes vivían solo en el navegador

  const ICONO_CLIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11l-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"/></svg>';
  const ICONO_EDITAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';

  // Los pacientes llegan de la API con claves cortas:
  // id, fid (id de la ficha), pn/sn/ap/am (nombres y apellidos), r (RUT), fn (nacimiento),
  // pv (previsión), fo (teléfono), d (fecha visita), m (motivo), x (diagnóstico),
  // t (tratamiento), o (observaciones), na (nº de adjuntos)
  let pacientes = [];
  let ultimaCarga = new Date();
  let actual = null;          // paciente abierto en el diálogo de edición
  let claveEdicion = null;    // "e:<id>" mientras se edita

  // Borradores (sessionStorage), archivos pendientes de subir y archivos ya guardados, por clave
  let borradores = {};
  const cola = {};
  const guardados = {};

  try { borradores = JSON.parse(sessionStorage.getItem(CLAVE_BORRADOR) || '{}') || {}; } catch (e) { borradores = {}; }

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

  function avisar(msg) {
    const t = el('toast');
    t.textContent = msg;
    t.classList.add('on');
    setTimeout(() => t.classList.remove('on'), 2400);
  }

  // Fecha local en formato AAAA-MM-DD (toISOString usa UTC y en la noche daría el día siguiente)
  function hoy() {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  function formatearFecha(s) {
    if (!s || s === '1900-01-01') return '—';
    const [a, m, d] = s.split('-');
    return `${d}/${m}/${a}`;
  }

  const nombreCompleto = (p) => [p.pn, p.sn, p.ap, p.am].filter(Boolean).join(' ');

  function tamano(n) {
    return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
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

  function cerrarSesion(motivo) {
    try {
      sessionStorage.removeItem('amh_sess');
      sessionStorage.removeItem(CLAVE_BORRADOR);
    } catch (e) { /* nada */ }
    const ir = () => { location.href = cfg.login + (motivo ? '?motivo=' + motivo : ''); };
    fetch(cfg.logout, { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRFToken': cfg.csrf } }).then(ir, ir);
  }

  // ---------- Formulario de paciente (nuevo y edición comparten campos) ----------

  function campo(id, etiqueta, attrs) {
    return `<div><label for="${id}">${etiqueta}</label><input id="${id}" ${attrs || ''}></div>`;
  }

  function camposPaciente(x) {
    const opciones = PREVISIONES.map((v) => `<option>${v}</option>`).join('');
    return '<div class="g2">' +
      campo(x + 'pn', 'Primer nombre', 'maxlength="60" autocomplete="off"') +
      campo(x + 'sn', 'Segundo nombre (opcional)', 'maxlength="60" autocomplete="off"') +
      campo(x + 'ap', 'Apellido paterno', 'maxlength="60" autocomplete="off"') +
      campo(x + 'am', 'Apellido materno', 'maxlength="60" autocomplete="off"') +
      campo(x + 'r', 'RUT', 'placeholder="12.345.678-5" maxlength="12" autocomplete="off"') +
      campo(x + 'fn', 'Fecha de nacimiento', 'type="date"') +
      `<div><label for="${x}pv">Previsión</label><select id="${x}pv"><option value="">Selecciona…</option>${opciones}</select></div>` +
      campo(x + 'fo', 'Teléfono', 'type="tel" inputmode="tel" placeholder="+56912345678" maxlength="13" autocomplete="off"') +
      '</div>';
  }

  el('pf-n').innerHTML = camposPaciente('n');
  el('pf-e').innerHTML = camposPaciente('e');
  el('er').readOnly = true; // el RUT no se puede cambiar al editar
  el('nr').addEventListener('input', (e) => { e.target.value = formatearRut(e.target.value); });

  function leerPaciente(x) {
    const g = (s) => el(x + s).value.trim();
    return {
      pn: g('pn'), sn: g('sn'), ap: g('ap'), am: g('am'),
      r: formatearRut(g('r')), fn: g('fn'), pv: g('pv'),
      fo: g('fo').replace(/\D/g, ''),
    };
  }

  // Devuelve el mensaje de error, o '' si todo está bien
  function validarPaciente(p, edicion) {
    if (p.pn.length < 2 || !REGEX_NOMBRE.test(p.pn)) return 'Ingresa el primer nombre (solo letras).';
    if (p.sn && !REGEX_NOMBRE.test(p.sn)) return 'El segundo nombre solo puede tener letras.';
    if (p.ap.length < 2 || !REGEX_NOMBRE.test(p.ap)) return 'Ingresa el apellido paterno (solo letras).';
    if (p.am.length < 2 || !REGEX_NOMBRE.test(p.am)) return 'Ingresa el apellido materno (solo letras).';
    if (!edicion && !rutValido(p.r)) return 'El RUT no es válido. Formato: 12.345.678-5';
    if (!p.fn || p.fn < '1900-01-02' || p.fn > hoy()) return 'Ingresa una fecha de nacimiento válida.';
    if (!p.pv) return 'Selecciona la previsión.';
    if (p.fo.length < 8 || p.fo.length > 12) return 'Ingresa un teléfono válido (8 a 12 dígitos).';
    return '';
  }

  // ---------- Borradores ----------

  function guardarBorradores() {
    try { sessionStorage.setItem(CLAVE_BORRADOR, JSON.stringify(borradores)); } catch (e) { /* nada */ }
  }

  // Foto de los campos del formulario (sin archivos ni campos de solo lectura)
  function instantanea(form) {
    const o = {};
    form.querySelectorAll('input,select,textarea').forEach((c) => {
      if (c.id && c.type !== 'file' && !c.readOnly) o[c.id] = c.value;
    });
    return o;
  }

  function rellenar(o) {
    Object.keys(o).forEach((id) => {
      const c = el(id);
      if (c && c.type !== 'file' && !c.readOnly) c.value = o[id];
    });
  }

  function seguirBorrador(form, obtenerClave) {
    const guardar = (e) => {
      const k = obtenerClave();
      if (!k || e.target.type === 'file') return;
      borradores[k] = instantanea(form);
      guardarBorradores();
    };
    form.addEventListener('input', guardar);
    form.addEventListener('change', guardar);
  }

  // ---------- Archivos adjuntos ----------

  function pintarArchivos(prefijo, clave) {
    const subidos = guardados[clave];
    let html = '';
    if (subidos === null) html += '<li class="fe">No se pudieron cargar los archivos guardados.</li>';
    (subidos || []).forEach((a) => {
      html += `<li><a href="${escapar(cfg.api + 'archivos/' + a.id + '/')}">${escapar(a.nombre)}</a>` +
        `<small>${tamano(a.tamano)} · ${formatearFecha(a.fecha)} · guardado</small></li>`;
    });
    (cola[clave] || []).forEach((f, i) => {
      html += `<li class="pn"><span>${escapar(f.name)}</span><small>${tamano(f.size)} · pendiente de subir</small>` +
        `<button type="button" class="rm" data-i="${i}" aria-label="Quitar ${escapar(f.name)}">×</button></li>`;
    });
    el(prefijo + '-fl').innerHTML = html || '<li class="fe">Sin archivos adjuntos.</li>';
  }

  function conectarArchivos(prefijo, obtenerClave, idError) {
    const input = el(prefijo + '-file');
    el(prefijo + '-fbtn').onclick = () => input.click();

    input.onchange = () => {
      const k = obtenerClave();
      const pendientes = cola[k] = cola[k] || [];
      const rechazados = [];
      Array.prototype.forEach.call(input.files, (f) => {
        if (!EXT_PERMITIDAS.test(f.name)) rechazados.push(f.name + ': tipo no permitido');
        else if (!f.size) rechazados.push(f.name + ': está vacío');
        else if (f.size > MAX_BYTES) rechazados.push(f.name + ': supera 10 MB');
        else if (!pendientes.some((z) => z.name === f.name && z.size === f.size)) pendientes.push(f);
      });
      input.value = '';
      pintarArchivos(prefijo, k);
      el(idError).textContent = rechazados.join(' · ');
    };

    el(prefijo + '-fl').addEventListener('click', (e) => {
      const quitar = e.target.closest('.rm');
      if (!quitar) return;
      (cola[obtenerClave()] || []).splice(Number(quitar.dataset.i), 1);
      pintarArchivos(prefijo, obtenerClave());
    });
  }

  // Sube los archivos de a uno. Devuelve la lista de los que fallaron.
  async function subirArchivos(fichaId, lista) {
    const fallos = [];
    for (const f of lista) {
      const datos = new FormData();
      datos.append('ficha', fichaId);
      datos.append('archivo', f, f.name);
      try {
        const resp = await fetch(cfg.api + 'archivos/', {
          method: 'POST', credentials: 'same-origin', headers: { 'X-CSRFToken': cfg.csrf }, body: datos,
        });
        let json = {};
        try { json = await resp.json(); } catch (e) { /* sin JSON */ }
        if (!resp.ok) throw new Error(json.error || 'Error ' + resp.status);
      } catch (err) {
        fallos.push({ f, m: err.message });
      }
    }
    return fallos;
  }

  // Deshabilita el botón principal del formulario mientras dura la tarea
  async function ejecutar(form, tarea) {
    const boton = form.querySelector('.pri');
    boton.disabled = true;
    try { return await tarea(); } finally { boton.disabled = false; }
  }

  // Después de guardar la ficha: sube los archivos pendientes. Si alguno falla,
  // reabre la edición con esos archivos en cola para reintentar.
  async function finalizar(guardado, clave, idError, idDialogo, mensaje) {
    delete borradores[clave];
    guardarBorradores();
    dibujarTabla();

    const pendientes = (cola[clave] || []).slice();
    if (!pendientes.length) {
      cola[clave] = [];
      el(idDialogo).close();
      avisar(mensaje);
      return;
    }
    if (!guardado.fid) {
      el(idError).textContent = 'La ficha se guardó, pero el servidor no devolvió su id para adjuntar archivos.';
      return;
    }

    const fallos = await subirArchivos(guardado.fid, pendientes);
    cola[clave] = [];
    if (!fallos.length) {
      el(idDialogo).close();
      avisar(`${mensaje} · ${pendientes.length} archivo(s) subido(s)`);
      return;
    }
    const claveEd = 'e:' + guardado.id;
    cola[claveEd] = fallos.map((z) => z.f);
    delete borradores[claveEd];
    el(idDialogo).close();
    abrirEdicion(guardado.id, false);
    el('e-err').textContent = 'La ficha se guardó, pero no se pudo subir: ' +
      fallos.map((z) => `${z.f.name} (${z.m})`).join('; ');
  }

  // ---------- Tabla ----------

  function dibujarTabla() {
    const texto = normalizar(buscador.value.trim());
    const lista = pacientes
      .filter((p) => !texto || normalizar(`${nombreCompleto(p)} ${p.r} ${[p.x, p.m, p.t, p.o].join(' ')}`).indexOf(texto) > -1)
      .sort((a, b) => (b.d || '').localeCompare(a.d || ''));

    tabla.innerHTML = lista.length
      ? lista.map((p) => {
          const id = escapar(p.id);
          const motivo = p.m ? escapar(p.m) : '<span class="mut">Sin registrar</span>';
          const adjuntos = p.na ? `<span class="clip" title="Archivos adjuntos">${ICONO_CLIP}${p.na}</span>` : '';
          const trat = p.t ? `<span class="nt">Tratamiento: ${escapar(p.t)}</span>` : '';
          const obs = p.o ? `<span class="nt">Obs.: ${escapar(p.o)}</span>` : '';
          return `<tr data-id="${id}">` +
            `<td>${escapar(nombreCompleto(p))}<small>${escapar(p.r)}</small></td>` +
            `<td class="nw">${formatearFecha(p.fn)}</td>` +
            `<td>${escapar(p.pv && p.pv !== 'Sin previsión' ? p.pv : '—')}</td>` +
            `<td class="nw">${p.fo && p.fo !== '0' ? '+' + escapar(p.fo) : '—'}</td>` +
            `<td class="nw">${formatearFecha(p.d)}</td>` +
            `<td>${motivo}</td>` +
            `<td><span class="tag">${escapar(p.x || 'Sin diagnóstico')}</span>${adjuntos}${trat}${obs}</td>` +
            `<td class="ac"><button class="ed" data-id="${id}" aria-label="Editar ficha de ${escapar(nombreCompleto(p))}">${ICONO_EDITAR}</button></td></tr>`;
        }).join('')
      : '<tr><td colspan="8" class="empty">No hay pacientes que coincidan con la búsqueda.</td></tr>';

    const hora = ultimaCarga.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
    el('conteo').textContent = `${lista.length} de ${pacientes.length} pacientes · actualizado ${hora}`;
  }

  async function cargar() {
    const j = await api(cfg.api);
    pacientes = j.pacientes;
    ultimaCarga = new Date();
    dibujarTabla();
  }

  buscador.addEventListener('input', dibujarTabla);
  tabla.addEventListener('click', (e) => {
    const fila = e.target.closest('tr[data-id]');
    if (fila) abrirEdicion(fila.dataset.id);
  });

  el('b-actualizar').onclick = async () => {
    try { await cargar(); avisar('Tabla actualizada'); } catch (err) { avisar(err.message); }
  };

  const cajaBusqueda = el('caja-busqueda');
  const botonBuscar = el('b-buscar');
  botonBuscar.onclick = () => {
    const abrir = !cajaBusqueda.classList.contains('open');
    cajaBusqueda.classList.toggle('open', abrir);
    botonBuscar.setAttribute('aria-expanded', String(abrir));
    if (abrir) buscador.focus();
    else { buscador.value = ''; dibujarTabla(); }
  };

  // ---------- Editar ficha ----------

  function abrirEdicion(id, conservarBorrador) {
    actual = pacientes.find((p) => String(p.id) === String(id)) || null;
    if (!actual) return;
    const k = claveEdicion = 'e:' + actual.id;

    const valores = {
      pn: actual.pn, sn: actual.sn, ap: actual.ap, am: actual.am, r: actual.r,
      fn: actual.fn === '1900-01-01' ? '' : actual.fn,
      pv: actual.pv,
      fo: actual.fo === '0' ? '' : actual.fo,
    };
    Object.keys(valores).forEach((c) => { el('e' + c).value = valores[c] || ''; });
    el('e-d').value = actual.d || hoy();
    el('e-m').value = actual.m || '';
    el('e-x').value = actual.x || '';
    el('e-t').value = actual.t || '';
    el('e-o').value = actual.o || '';
    el('e-err').textContent = '';

    const borrador = conservarBorrador !== false && borradores[k];
    if (borrador) rellenar(borrador);
    el('dr-e').hidden = !(borrador || (cola[k] || []).length);

    guardados[k] = undefined;
    pintarArchivos('e', k);
    if (actual.fid) {
      api(cfg.api + 'archivos/?ficha=' + actual.fid)
        .then((j) => { guardados[k] = j.archivos || []; })
        .catch(() => { guardados[k] = null; })
        .then(() => { if (k === claveEdicion) pintarArchivos('e', k); });
    }
    el('d-edicion').showModal();
  }

  el('f-edicion').onsubmit = async (e) => {
    e.preventDefault();
    if (!actual) return;
    const datos = leerPaciente('e');
    const error = validarPaciente(datos, true);
    const fecha = el('e-d').value;
    const diagnostico = el('e-x').value.trim();
    if (error) { el('e-err').textContent = error; return; }
    if (!fecha || !diagnostico) { el('e-err').textContent = 'Completa la fecha y el diagnóstico.'; return; }

    datos.d = fecha;
    datos.x = diagnostico;
    datos.m = el('e-m').value.trim();
    datos.t = el('e-t').value.trim();
    datos.o = el('e-o').value.trim();

    const viejo = actual;
    const clave = claveEdicion;
    try {
      await ejecutar(el('f-edicion'), async () => {
        const j = await api(cfg.api + viejo.id + '/', datos);
        pacientes[pacientes.indexOf(viejo)] = j.paciente;
        await finalizar(j.paciente, clave, 'e-err', 'd-edicion', 'Ficha actualizada');
      });
    } catch (err) {
      el('e-err').textContent = err.message;
    }
  };

  el('dx-e').onclick = () => {
    if (!actual) return;
    const id = actual.id;
    delete borradores[claveEdicion];
    cola[claveEdicion] = [];
    guardarBorradores();
    el('d-edicion').close();
    abrirEdicion(id, false);
  };

  // ---------- Agregar paciente ----------

  function abrirPaciente(conservarBorrador) {
    el('f-paciente').reset();
    el('e-pac').textContent = '';
    const borrador = conservarBorrador !== false && borradores.n;
    if (borrador) rellenar(borrador);
    el('dr-n').hidden = !borrador;
    el('d-paciente').showModal();
  }

  el('b-paciente').onclick = () => abrirPaciente();
  el('dx-n').onclick = () => {
    delete borradores.n;
    guardarBorradores();
    el('d-paciente').close();
    abrirPaciente(false);
  };

  el('f-paciente').onsubmit = async (e) => {
    e.preventDefault();
    const datos = leerPaciente('n');
    const error = validarPaciente(datos, false);
    if (error) { el('e-pac').textContent = error; return; }
    if (pacientes.some((z) => z.r === datos.r)) { el('e-pac').textContent = 'Ese RUT ya está registrado.'; return; }

    try {
      await ejecutar(el('f-paciente'), async () => {
        const j = await api(cfg.api, datos);
        pacientes.push(j.paciente);
        delete borradores.n;
        guardarBorradores();
        dibujarTabla();
        el('d-paciente').close();
        avisar('Paciente guardado en la base de datos');
      });
    } catch (err) {
      el('e-pac').textContent = err.message;
    }
  };

  // ---------- Agregar ficha a un paciente existente ----------

  function abrirFicha(conservarBorrador) {
    el('f-ficha').reset();
    el('e-ficha').textContent = '';
    el('f-p').innerHTML = pacientes
      .map((p) => `<option value="${escapar(p.id)}">${escapar(nombreCompleto(p))}</option>`).join('');
    el('f-d').value = hoy();

    const borrador = conservarBorrador !== false && borradores.f;
    if (borrador) rellenar(borrador);
    el('dr-f').hidden = !(borrador || (cola.f || []).length);
    pintarArchivos('f', 'f');
    el('d-ficha').showModal();
  }

  el('b-ficha').onclick = () => abrirFicha();
  el('dx-f').onclick = () => {
    delete borradores.f;
    cola.f = [];
    guardarBorradores();
    el('d-ficha').close();
    abrirFicha(false);
  };

  el('f-ficha').onsubmit = async (e) => {
    e.preventDefault();
    const paciente = pacientes.find((z) => String(z.id) === el('f-p').value);
    const fecha = el('f-d').value;
    const diagnostico = el('f-x').value.trim();
    if (!paciente || !fecha || !diagnostico) {
      el('e-ficha').textContent = 'Completa paciente, fecha y diagnóstico.';
      return;
    }

    try {
      await ejecutar(el('f-ficha'), async () => {
        const j = await api(cfg.api + paciente.id + '/', {
          ficha_nueva: true, d: fecha, x: diagnostico,
          m: el('f-m').value.trim(), t: el('f-t').value.trim(), o: el('f-o').value.trim(),
        });
        pacientes[pacientes.indexOf(paciente)] = j.paciente;
        delete borradores['e:' + paciente.id];
        await finalizar(j.paciente, 'f', 'e-ficha', 'd-ficha', 'Ficha guardada');
      });
    } catch (err) {
      el('e-ficha').textContent = err.message;
    }
  };

  seguirBorrador(el('f-paciente'), () => 'n');
  seguirBorrador(el('f-edicion'), () => (actual ? claveEdicion : null));
  seguirBorrador(el('f-ficha'), () => 'f');
  conectarArchivos('e', () => claveEdicion, 'e-err');
  conectarArchivos('f', () => 'f', 'e-ficha');

  addEventListener('beforeunload', (e) => {
    if (Object.keys(cola).some((k) => cola[k] && cola[k].length)) { e.preventDefault(); e.returnValue = ''; }
  });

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

  // Pasa a la base de datos lo que antes se guardaba solo en el navegador (localStorage)
  function desdeLegado(l) {
    const t = l.n.trim().split(/\s+/);
    const n = t.length;
    return {
      pn: t[0],
      sn: n > 3 ? t.slice(1, n - 2).join(' ') : '',
      ap: n > 2 ? t[n - 2] : (t[1] || ''),
      am: n > 2 ? t[n - 1] : '',
      r: l.r, fn: '', pv: '', fo: '',
      d: l.d || '', x: l.x || '', o: l.o || '',
    };
  }

  async function cargaInicial() {
    await cargar();

    let legado = null;
    try {
      const crudo = localStorage.getItem(CLAVE_LEGADO);
      if (crudo) legado = JSON.parse(crudo);
    } catch (e) { /* nada */ }

    const limpiar = () => { try { localStorage.removeItem(CLAVE_LEGADO); } catch (e) { /* nada */ } };
    const existentes = new Set(pacientes.map((p) => p.r));
    const nuevos = Array.isArray(legado)
      ? legado.filter((l) => l && l.r && l.n).map(desdeLegado).filter((z) => !existentes.has(z.r))
      : [];

    if (!nuevos.length) { limpiar(); return; }
    const j = await api(cfg.api + 'importar/', { pacientes: nuevos });
    limpiar();
    await cargar();
    avisar(j.creados + ' pacientes guardados en la base de datos');
  }

  cargaInicial().catch((err) => {
    tabla.innerHTML = `<tr><td colspan="8" class="empty">No se pudo cargar la lista: ${escapar(err.message)}</td></tr>`;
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
