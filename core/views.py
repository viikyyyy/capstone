# core/views.py
import csv
import json
import re
import hashlib, hmac, io, logging, os, secrets, uuid

from datetime import date, datetime, time, timedelta
from functools import wraps
from django.conf import settings
from django.contrib import messages
from django.contrib.auth import authenticate, login, logout
from django.contrib.auth.decorators import login_required
from django.core.exceptions import PermissionDenied
from django.db import IntegrityError, transaction, connection
from django.db.models import Q
from django.urls import reverse
from django.http import HttpResponse, HttpResponseRedirect, JsonResponse, FileResponse, Http404
from django.shortcuts import get_object_or_404, redirect, render
from django.utils import timezone
from django.views.decorators.http import require_http_methods, require_POST
from .models import Paciente, Ficha, Archivo
from .models import Usuario, Auditoria, CodigoCorreo
from django.core.mail import send_mail
from django.contrib.auth import update_session_auth_hash
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.core.files.storage import default_storage
from . import almacen





MAX_BYTES = 10 * 1024 * 1024
EXT_OK = {"pdf", "png", "jpg", "jpeg", "webp", "doc", "docx", "txt"}

LOBBY_POR_ROL = {
    "medico": "lobby_medico",
    "auditor": "lobby_auditor",
    "administrativo": "lobby_admin",
}


class HttpResponseSeeOther(HttpResponseRedirect):
    """Redirección 303 (RFC 9110, sec. 15.4.4): la forma correcta de responder
    a un POST con 'ahora pide esta otra página con GET'. Evita que al recargar
    el navegador vuelva a enviar el formulario."""
    status_code = 303


def rol_requerido(*roles):
    """Deja pasar solo a usuarios con sesión y alguno de los roles indicados.
    Sin sesión -> redirige al login. Con sesión pero rol equivocado -> 403
    Forbidden (RFC 9110, sec. 15.5.4)."""
    def decorador(vista):
        @wraps(vista)
        def envoltura(request, *args, **kwargs):
            if request.user.rol not in roles:
                raise PermissionDenied
            return vista(request, *args, **kwargs)
        return login_required(envoltura)
    return decorador


# ---------------------------------------------------------------------------
# Páginas
# ---------------------------------------------------------------------------

def inicio(request):
    return render(request, 'core/inicio.html')


def loginmed(request):
    # Mensaje cuando el portal cerró la sesión por inactividad (ver temporizador en los lobbies).
    if request.method == 'GET' and request.GET.get('motivo') == 'inactividad':
        messages.warning(request, 'Tu sesión se cerró por inactividad (8 minutos). Inicia sesión nuevamente.')

    # Si ya hay sesión iniciada, no tiene sentido mostrar el login otra vez.
    if request.user.is_authenticated:
        destino = LOBBY_POR_ROL.get(request.user.rol)
        if destino:
            return redirect(destino)

    if request.method == 'POST':
        rut_o_correo = request.POST.get('username', '').strip()
        password_ingresada = request.POST.get('password', '')

        user = authenticate(request, username=rut_o_correo, password=password_ingresada)

        # Mensaje genérico a propósito: no revelamos si falló el usuario o la clave.
        if user is None:
            messages.error(request, 'RUT, correo o contraseña incorrectos.')
        elif user.estado != 'activo':
            messages.error(request, 'Tu cuenta no está activa. Contacta al administrador.')
        elif user.rol not in LOBBY_POR_ROL:
            # Por ejemplo "paciente": existe, pero este portal no tiene página para él.
            messages.error(request, 'Tu perfil no tiene acceso a este portal.')
        else:
            login(request, user)
            auditar(request, "acceso", "sesion", user.pk, "Inicio de sesión")
            return HttpResponseSeeOther(redirect(LOBBY_POR_ROL[user.rol]).url)

    return render(request, 'core/login_med.html')


@require_POST
def logout_view(request):
    """Cierra la sesión de Django. Solo acepta POST (un GET no debería cambiar
    el estado del servidor, RFC 9110 sec. 9.2.1) y 204 = hecho, sin contenido."""
    logout(request)
    return HttpResponse(status=204)


@require_POST
@login_required
def ping(request):
    """Latido de la página: basta con que llegue la petición para que Django renueve la sesión."""
    return HttpResponse(status=204)


def loginpac(request):
    """Portal de pacientes. Cualquier cuenta activa puede entrar (un médico, administrativo o
    auditor también puede ser paciente); el destino siempre es lobby_paciente."""
    if request.method == "POST":
        d = _json_body(request)
        ident = str(d.get("username", "")).strip()
        user = authenticate(request, username=ident, password=str(d.get("password", "")))
        # Mensaje genérico a propósito: no revelamos si falló el usuario o la clave.
        if user is None:
            return err("RUT, correo o contraseña incorrectos.", 401)
        if user.estado != "activo":
            return err("Tu cuenta no está activa. Contacta al administrador.", 403)
        login(request, user)
        if user.rol == "paciente":
            asegurar_paciente(user)   # cuentas creadas antes de este cambio: se les crea su fila en paciente
        auditar(request, "acceso", "sesion", user.pk, "Inicio de sesión (portal paciente)")
        return JsonResponse({"ok": True, "destino": reverse("lobby_paciente")})
    if request.user.is_authenticated:
        return redirect("lobby_paciente")
    return render(request, 'core/login_pac.html')


@rol_requerido('medico')
def lobby_medico_view(request):
    return render(request, 'core/lobby_medico.html')


@rol_requerido('auditor')
def lobby_auditor_view(request):
    return render(request, 'core/lobby_auditor.html')


@rol_requerido('administrativo')
def lobby_admin_view(request):
    context = {
        'titulo': 'Panel de Administración'
    }
    return render(request, 'core/lobby_admin.html', context)


# ---------------------------------------------------------------------------
# Portal del paciente (lobby_paciente.html / login_pac.html)
#

# ---------------------------------------------------------------------------
SIN_DATO = date(1900, 1, 1)   
MSG_NO_CUENTA = "No pudimos crear la cuenta con esos datos. Si ya te registraste, inicia sesión."


def _json_body(request):
    try:
        d = json.loads(request.body or "{}")
    except ValueError:
        return {}
    return d if isinstance(d, dict) else {}


def _ip(request):
    return (request.META.get("HTTP_X_FORWARDED_FOR", "").split(",")[0].strip() or request.META.get("REMOTE_ADDR", ""))[:45]


def asegurar_paciente(u, nacimiento=None):
   
    p = Paciente.objects.filter(rut=u.rut, dv_rut=u.dv_rut).first()
    if p is None:
        p = Paciente.objects.create(rut=u.rut, dv_rut=u.dv_rut, pnombre=u.pnombre, snombre=u.snombre,
                                    apellidop=u.apellidop, apellidom=u.apellidom,
                                    fecha_nacimiento=nacimiento or SIN_DATO, usuario=None)
    return p


def paciente_de(user):

    p = Paciente.objects.filter(rut=user.rut, dv_rut=user.dv_rut).first()
    fn = getattr(user, "fecha_nacimiento", None)
    if p and fn and p.fecha_nacimiento != fn:
        return None
    return p


@require_POST
def api_registro_paciente(request):
    """Crea una cuenta de paciente. Solo se permite si ya existe un registro clínico con ese RUT
    Y esa fecha de nacimiento: el RUT por sí solo no es secreto y daría acceso a fichas ajenas."""
    d = _json_body(request)
    try:
        rut, dv = split_rut(str(d.get("r", "")))
        email = str(d.get("e", "")).strip().lower()
        validate_email(email)
        fn = date.fromisoformat(str(d.get("fn", "")))
    except (ValueError, IndexError, ValidationError):
        return err("Revisa tu RUT, correo y fecha de nacimiento.")
    if not rut_valido(rut, dv):
        return err("El RUT no es válido.")
    pw = str(d.get("pw", ""))
    
    if not 8 <= len(pw) <= 64:
        return err("La contraseña debe tener entre 8 y 64 caracteres.")

    
    p = Paciente.objects.filter(rut=rut, dv_rut=dv).first()
    if p is not None and p.fecha_nacimiento not in (fn, SIN_DATO):
        return err("No pudimos verificar tus datos. Revisa tu RUT y fecha de nacimiento, "
                   "o consulta en admisión del hospital.", 404)
    # Una cuenta que nunca confirmó su correo no bloquea el RUT ni el correo: se reemplaza por la nueva solicitud.
    Usuario.objects.filter(Q(rut=rut, dv_rut=dv) | Q(correo__iexact=email), estado="pendiente").delete()
    if Usuario.objects.filter(Q(rut=rut, dv_rut=dv) | Q(correo__iexact=email)).exists():
        return err(MSG_NO_CUENTA, 409)
    vinculada = p is not None and p.fecha_nacimiento == fn

    if vinculada:
        # Los nombres salen del registro clínico, no de lo que escriba quien se registra.
        pn, sn, ap, am = p.pnombre, p.snombre, p.apellidop, p.apellidom
    else:
        t = " ".join(str(d.get("n", "")).split()).split(" ")
        if len(t) < 2 or not re.fullmatch(r"[^\W\d_]+(?:[ '.-][^\W\d_]+)*", " ".join(t)):
            return err("Escribe tu nombre y al menos un apellido (solo letras).")
        pn, ap = t[0], (t[-2] if len(t) > 2 else t[1])
        sn = (" ".join(t[1:-2]) or None) if len(t) > 3 else None
        am = t[-1] if len(t) > 2 else None
    u = Usuario(rut=rut, dv_rut=dv, pnombre=pn, snombre=sn, apellidop=ap, apellidom=am,
                correo=email, rol="paciente", estado="pendiente", is_active=False)
    u.fecha_nacimiento = fn   # queda guardada para vincular la ficha más adelante sin que otra persona use el RUT
    try:
        validate_password(pw, u)
    except ValidationError as e:
        return err(" ".join(e.messages))
    try:
        with transaction.atomic():
            u.set_password(pw)
            u.save()
    except IntegrityError:
        return err(MSG_NO_CUENTA, 409)
    Auditoria.objects.create(usuario=u, accion="creacion", entidad_afectada="usuario", id_entidad_afectada=u.pk,
                             detalle="Cuenta de paciente creada (pendiente de confirmar correo)" + (" y vinculada a su registro clínico" if vinculada else " (sin registro clínico previo)"),
                             ip_origen=_ip(request) or None)
    request.session["pend_fn"] = {"e": email, "fn": fn.isoformat()}   # se usa al confirmar el correo
    try:
        _enviar_codigo(email, "registro")
    except Exception:
        log.exception("No se pudo enviar el código de confirmación")
        u.delete()
        return err("No pudimos enviar el correo de confirmación. Intenta de nuevo en unos minutos.", 502)
    return JsonResponse({"ok": True, "pendiente": True}, status=201)


@login_required(login_url="login_pac")
def lobby_paciente_view(request):
    return render(request, "core/lobby_paciente.html")


@login_required(login_url="login_pac")
@require_http_methods(["GET"])
def api_mi_resumen(request):
    """Todo lo que el hospital tiene del usuario con sesión iniciada: solo SU registro (por RUT)."""
    u = request.user
    p = paciente_de(u)
    out = {
        "usuario": {"nombre": "%s %s" % (u.pnombre, u.apellidop), "correo": u.correo,
                    "rut": fmt_rut(u.rut, u.dv_rut), "rol": u.rol,
                    "fono": getattr(u, "fono", None) or (str(int(p.fono)) if p and p.fono is not None else "")},
        "paciente": None,
        "fichas": [],
    }
    if p:
        out["paciente"] = {"fecha_nacimiento": p.fecha_nacimiento.isoformat() if p.fecha_nacimiento != SIN_DATO else "",
                           "prevision": p.prevision or "", "fono": str(int(p.fono)) if p.fono is not None else ""}
        fichas = list(Ficha.objects.filter(paciente=p).select_related("usuario").order_by("-fecha_atencion"))
        por_ficha = {}
        for a in Archivo.objects.filter(ficha__in=fichas).order_by("-fecha_carga"):
            por_ficha.setdefault(a.ficha_id, []).append({
                "id": a.pk, "nombre": a.nombre_archivo, "tipo": a.get_tipo_archivo_display(),
                "tamano": a.tamano_bytes, "fecha": a_fecha(a.fecha_carga),
                "url": reverse("api_mi_archivo", args=[a.pk])})
        out["fichas"] = [{
            "id": f.pk, "fecha": a_fecha(f.fecha_atencion), "motivo": f.motivo_consulta or "",
            "diagnostico": f.diagnostico or "", "tratamiento": f.tratamiento or "",
            "observaciones": f.observaciones or "",
            "medico": "%s %s" % (f.usuario.pnombre, f.usuario.apellidop),
            "archivos": por_ficha.get(f.pk, [])} for f in fichas]
        auditar(request, "acceso", "paciente", p.pk, "El paciente consultó su propia información")
    return JsonResponse(out)


def _responder_archivo(ruta, nombre, hash_esperado):
    """Lee el archivo desde su almacenamiento (Azure SQL), verifica su SHA-256 y lo devuelve como descarga.
    Si algo falla devuelve una respuesta de error (status != 200)."""
    try:
        datos = almacen.leer(ruta)
    except Exception:
        logging.getLogger(__name__).exception("No se pudo leer el archivo desde Azure SQL")
        return HttpResponse("No se pudo obtener el archivo en este momento. Intenta nuevamente.", status=503, content_type="text/plain; charset=utf-8")
    if datos is None:
        raise Http404
    if hash_esperado and hashlib.sha256(datos).hexdigest() != hash_esperado.lower():
        logging.getLogger(__name__).error("Hash distinto al descargar %s", ruta)
        return HttpResponse("El archivo no superó la verificación de integridad.", status=500, content_type="text/plain; charset=utf-8")
    resp = FileResponse(io.BytesIO(datos), as_attachment=True, filename=nombre)
    resp["X-Content-Type-Options"] = "nosniff"
    return resp


@login_required(login_url="login_pac")
def api_mi_archivo(request, pk):
    """Descarga de un archivo, solo si pertenece a una ficha del propio usuario (mismo RUT)."""
    u = request.user
    p = paciente_de(u)
    a = Archivo.objects.filter(pk=pk, ficha__paciente=p).first() if p else None
    if not a:
        raise Http404
    resp = _responder_archivo(a.url_storage, a.nombre_archivo, a.hash_integridad)
    if resp.status_code == 200:
        auditar(request, "exportacion", "archivo", pk, "El paciente descargó «%s» (ficha #%s)" % (a.nombre_archivo, a.ficha_id))
    return resp


@login_required(login_url="login_pac")
@require_POST
def api_mi_perfil(request):
    """Desde el portal del paciente solo se puede cambiar el correo y el teléfono (nunca nombre, RUT ni rol).
    El teléfono vive en la tabla paciente (campo fono)."""
    d = _json_body(request)
    u = Usuario.objects.get(pk=request.user.pk)
    nuevo_correo, fo, p = None, None, None
    if "m" in d:
        m = str(d["m"]).strip().lower()
        try:
            validate_email(m)
        except ValidationError:
            return err("Escribe un correo válido.")
        if Usuario.objects.filter(correo__iexact=m).exclude(pk=u.pk).exists():
            return err("Ese correo ya está en uso.", 409)
        if m != u.correo:
            nuevo_correo = m
    if "fo" in d:
        fo = re.sub(r"\D", "", str(d["fo"]))
        if fo and not 8 <= len(fo) <= 12:
            return err("Ingresa un teléfono válido (8 a 12 dígitos).")
        # Las cuentas de paciente siempre tienen su fila; otros roles solo si ya son pacientes del hospital.
        p = asegurar_paciente(u) if u.rol == "paciente" else Paciente.objects.filter(rut=u.rut, dv_rut=u.dv_rut).first()
        if p is None:
            if fo:
                return err("Tu teléfono se guarda en tu ficha de paciente, y todavía no tienes una en el hospital.")
            fo = None
    campos = []
    with transaction.atomic():
        if nuevo_correo:
            u.correo = nuevo_correo
            u.save(update_fields=["correo"])
            campos.append("correo")
        if p is not None and fo is not None:
            nuevo = int(fo) if fo else None
            if nuevo != (int(p.fono) if p.fono is not None else None):
                p.fono = nuevo
                p.save(update_fields=["fono"])
                campos.append("teléfono")
        if campos:
            auditar(request, "modificacion", "usuario", u.pk, "Perfil propio (paciente) — campos modificados: " + ", ".join(campos))
    p = p or Paciente.objects.filter(rut=u.rut, dv_rut=u.dv_rut).first()
    return JsonResponse({"correo": u.correo, "fono": str(int(p.fono)) if p and p.fono is not None else ""})


# ---------------------------------------------------------------------------
# API de pacientes (usada por lobby_medico.html)
# ---------------------------------------------------------------------------

def split_rut(txt):
    c = re.sub(r"[^0-9kK]", "", txt or "").upper()
    return int(c[:-1]), c[-1]

def fmt_rut(n, dv):
    return f"{int(n):,}".replace(",", ".") + f"-{dv}"

def a_datetime(iso):
    """Fecha 'YYYY-MM-DD' -> datetime a mediodía (evita corrimientos de día por zona horaria)."""
    v = datetime.combine(date.fromisoformat(iso), time(12, 0))
    return timezone.make_aware(v) if settings.USE_TZ else v

def a_fecha(dt):
    if settings.USE_TZ:
        dt = timezone.localtime(dt)
    return dt.date().isoformat()

def ultima_ficha(p):
    return Ficha.objects.filter(paciente=p).order_by("-fecha_atencion").first()

def a_json(p):
    f = ultima_ficha(p)
    return {
        "id": p.pk, "pn": p.pnombre, "sn": p.snombre or "", "ap": p.apellidop, "am": p.apellidom or "",
        "r": fmt_rut(p.rut, p.dv_rut),
        "fn": p.fecha_nacimiento.isoformat() if p.fecha_nacimiento else "",
        "pv": p.prevision or "",
        "fo": str(int(p.fono)) if p.fono is not None else "",
        "d": a_fecha(f.fecha_atencion) if f else "",
        "x": (f.diagnostico or "") if f else "",
        "o": (f.observaciones or "") if f else "",
        # --- nuevo ---
        "m": (f.motivo_consulta or "") if f else "",
        "t": (f.tratamiento or "") if f else "",
        "fid": f.pk if f else None,
        "na": Archivo.objects.filter(ficha=f).count() if f else 0,
    }
def aplicar(p, d):
    """Copia los datos personales del JSON al paciente (el RUT no se modifica)."""
    p.pnombre = d["pn"].strip()
    p.snombre = (d.get("sn") or "").strip() or None
    p.apellidop = d["ap"].strip()
    p.apellidom = (d.get("am") or "").strip() or None
    # fecha_nacimiento es obligatoria en la BD: 1900-01-01 = "sin dato" (solo pacientes importados incompletos)
    p.fecha_nacimiento = date.fromisoformat(d["fn"]) if d.get("fn") else date(1900, 1, 1)
    p.prevision = d.get("pv") or None
    p.fono = int(d["fo"]) if d.get("fo") else None

PAC_CAMPOS = ("primer nombre", "segundo nombre", "apellido paterno", "apellido materno",
              "fecha de nacimiento", "previsión", "teléfono")

def _datos_pac(p):
    return (p.pnombre, p.snombre, p.apellidop, p.apellidom, p.fecha_nacimiento, p.prevision, p.fono)

def _pac_de_ficha(fid):
    f = Ficha.objects.select_related("paciente").filter(pk=fid).first()
    return ("%s %s" % (f.paciente.pnombre, f.paciente.apellidop)) if f else ""

def guardar_ficha(p, d, user, nueva):
    """Devuelve (ficha, creada, campos_modificados), o None si no venían datos de ficha."""
    if not d.get("d") or not d.get("x") or d["x"] == "Sin diagnóstico":
        return None
    fecha = a_datetime(d["d"])
    motivo = (d.get("m") or "").strip() or None
    tratamiento = (d.get("t") or "").strip() or None
    obs = (d.get("o") or "").strip() or None
    f = None if nueva else ultima_ficha(p)
    if f:
        cambios = [n for n, antes, ahora in (
            ("fecha de atención", a_fecha(f.fecha_atencion), d["d"]),
            ("motivo de consulta", f.motivo_consulta or "", motivo or ""),
            ("diagnóstico", f.diagnostico or "", d["x"]),
            ("tratamiento", f.tratamiento or "", tratamiento or ""),
            ("observaciones", f.observaciones or "", obs or "")) if antes != ahora]
        if not cambios:
            return f, False, []
        f.diagnostico = d["x"]
        f.motivo_consulta = motivo
        f.tratamiento = tratamiento
        f.observaciones = obs
        f.fecha_atencion = fecha
        f.fecha_modificacion = timezone.now()
        f.save()
        return f, False, cambios
    f = Ficha.objects.create(paciente=p, usuario=user, diagnostico=d["x"],
                             motivo_consulta=motivo, tratamiento=tratamiento,
                             observaciones=obs)
    # fecha_atencion es auto_now_add: se corrige con update() para respetar la fecha elegida
    Ficha.objects.filter(pk=f.pk).update(fecha_atencion=fecha)
    return f, True, []

def err(msg, status=400):
    return JsonResponse({"error": msg}, status=status)


@rol_requerido('medico')
@require_http_methods(["GET", "POST"])
def api_pacientes(request):
    mios = Paciente.objects.filter(usuario=request.user)
    if request.method == "GET":
        return JsonResponse({"pacientes": [a_json(p) for p in mios.order_by("apellidop", "pnombre")]})
    try:
        d = json.loads(request.body or "{}")
        rut, dv = split_rut(d["r"])
        if Paciente.objects.filter(rut=rut, dv_rut=dv).exists():
            return err("Ese RUT ya está registrado.", 409)
        with transaction.atomic():
            p = Paciente(rut=rut, dv_rut=dv, usuario=request.user)
            aplicar(p, d)
            p.save()
            auditar(request, "creacion", "paciente", p.pk,
                    "Paciente registrado: %s %s (RUT %s)" % (p.pnombre, p.apellidop, fmt_rut(p.rut, p.dv_rut)))
    except (KeyError, ValueError):
        return err("Datos del paciente incompletos o inválidos.")
    return JsonResponse({"paciente": a_json(p)}, status=201)


@rol_requerido('medico')
@require_http_methods(["POST"])
def api_paciente(request, pk):
    p = get_object_or_404(Paciente, pk=pk, usuario=request.user)
    try:
        d = json.loads(request.body or "{}")
        with transaction.atomic():
            if "pn" in d:
                antes = _datos_pac(p)
                aplicar(p, d)
                p.save()
                cam = [n for n, a, b in zip(PAC_CAMPOS, antes, _datos_pac(p)) if a != b]
                if cam:
                    auditar(request, "modificacion", "paciente", p.pk, "Campos modificados: " + ", ".join(cam))
            res = guardar_ficha(p, d, request.user, nueva=bool(d.get("ficha_nueva")))
            if res:
                f, creada, cam = res
                nom = "%s %s" % (p.pnombre, p.apellidop)
                if creada:
                    auditar(request, "creacion", "ficha", f.pk, "Ficha creada — Paciente " + nom)
                elif cam:
                    auditar(request, "modificacion", "ficha", f.pk,
                            "Paciente %s — campos modificados: %s" % (nom, ", ".join(cam)))
    except (KeyError, ValueError):
        return err("Datos inválidos.")
    return JsonResponse({"paciente": a_json(p)})


@rol_requerido('medico')
@require_http_methods(["POST"])
@transaction.atomic
def api_pacientes_importar(request):
    creados = 0
    for d in json.loads(request.body or "{}").get("pacientes", []):
        rut, dv = split_rut(d["r"])
        if Paciente.objects.filter(rut=rut, dv_rut=dv).exists():
            continue
        p = Paciente(rut=rut, dv_rut=dv, usuario=request.user)
        aplicar(p, d)
        p.save()
        guardar_ficha(p, d, request.user, nueva=True)
        creados += 1
    return JsonResponse({"creados": creados})
def _es_mi_ficha(c, ficha_id, uid):
    c.execute("SELECT 1 FROM ficha WHERE id_ficha=%s AND id_usuario=%s", [ficha_id, uid])
    return c.fetchone() is not None
 
 
@rol_requerido('medico')
@require_http_methods(["GET", "POST"])
def api_archivos(request):
    uid = request.user.pk
 
    if request.method == "GET":                       # lista de archivos de una ficha
        ficha = request.GET.get("ficha", "")
        if not ficha.isdigit():
            return JsonResponse({"error": "Ficha inválida"}, status=400)
        with connection.cursor() as c:
            if not _es_mi_ficha(c, int(ficha), uid):
                return JsonResponse({"error": "No autorizado"}, status=403)
            c.execute("SELECT id_archivo, nombre_archivo, tamano_bytes, fecha_carga "
                      "FROM archivo WHERE id_ficha=%s ORDER BY fecha_carga DESC", [int(ficha)])
            filas = c.fetchall()
        auditar(request, "acceso", "ficha", int(ficha), "Consulta de ficha — Paciente " + _pac_de_ficha(int(ficha)))
        return JsonResponse({"archivos": [
            {"id": r[0], "nombre": r[1], "tamano": r[2], "fecha": r[3].date().isoformat()} for r in filas]})
 
    # POST: subir un archivo
    f, ficha = request.FILES.get("archivo"), request.POST.get("ficha", "")
    if not f or not ficha.isdigit():
        return JsonResponse({"error": "Falta el archivo o la ficha"}, status=400)
    nombre = re.sub(r"[^\w.\- ]", "_", os.path.basename(f.name))[:200] or "archivo"
    ext = nombre.rsplit(".", 1)[-1].lower() if "." in nombre else ""
    if ext not in EXT_OK:
        return JsonResponse({"error": "Tipo de archivo no permitido"}, status=400)
    if f.size == 0 or f.size > MAX_BYTES:
        return JsonResponse({"error": "El archivo está vacío o supera 10 MB"}, status=400)
 
    with connection.cursor() as c:
        if not _es_mi_ficha(c, int(ficha), uid):
            return JsonResponse({"error": "No autorizado"}, status=403)
 
    h = hashlib.sha256()
    for chunk in f.chunks():
        h.update(chunk)
    f.seek(0)
    # El archivo se guarda dentro de Azure SQL (ver almacen.py); en PostgreSQL queda la referencia, tamaño y hash SHA-256
    try:
        ruta = almacen.guardar(f, "fichas/%s/%s_%s" % (ficha, uuid.uuid4().hex, nombre), h.hexdigest(), f.size, nombre)
    except Exception:
        logging.getLogger(__name__).exception("No se pudo guardar el archivo en Azure SQL")
        return JsonResponse({"error": "No se pudo guardar el archivo en este momento. Intenta nuevamente."}, status=503)
    try:
        with connection.cursor() as c:
            c.execute("INSERT INTO archivo (tipo_archivo, nombre_archivo, url_storage, hash_integridad, "
                      "tamano_bytes, fecha_carga, id_usuario, id_ficha) VALUES (%s,%s,%s,%s,%s,now(),%s,%s) "
                      "RETURNING id_archivo", [ext, nombre, ruta, h.hexdigest(), f.size, uid, int(ficha)])
            nuevo = c.fetchone()[0]
    except Exception:
        almacen.eliminar(ruta)
        raise
    auditar(request, "creacion", "archivo", nuevo, "Archivo «%s» adjuntado a ficha #%s — Paciente %s" % (nombre, ficha, _pac_de_ficha(int(ficha))))
    return JsonResponse({"archivo": {"id": nuevo, "nombre": nombre}}, status=201)
 
 
@rol_requerido('medico')
def api_archivo_descargar(request, pk):
    with connection.cursor() as c:
        c.execute("SELECT a.nombre_archivo, a.url_storage, a.id_ficha, a.hash_integridad FROM archivo a JOIN ficha f ON f.id_ficha=a.id_ficha "
                  "WHERE a.id_archivo=%s AND f.id_usuario=%s", [pk, request.user.pk])
        r = c.fetchone()
    if not r:
        raise Http404
    resp = _responder_archivo(r[1], r[0], r[3])
    if resp.status_code == 200:
        auditar(request, "exportacion", "archivo", pk, "Descarga de «%s» (ficha #%s)" % (r[0], r[2]))
    return resp
 

# ---------------------------------------------------------------------------
# API de usuarios (usada por lobby_admin.html) — solo rol "administrativo"
# ---------------------------------------------------------------------------
ROLES_OK = {"medico", "administrativo", "auditor", "paciente"}
ROL_A_FRONT = {"administrativo": "admin"}   # el HTML usa "admin"; la BD usa "administrativo"
ROL_A_BD = {"admin": "administrativo"}


def rut_valido(rut, dv):
    s, m = 0, 2
    for ch in reversed(str(rut)):
        s += int(ch) * m
        m = 2 if m == 7 else m + 1
    r = 11 - s % 11
    return dv == ("0" if r == 11 else "K" if r == 10 else str(r))


def usuario_json(u, yo_id):
    return {"id": u.pk, "pn": u.pnombre, "sn": u.snombre or "", "ap": u.apellidop, "am": u.apellidom or "",
            "r": fmt_rut(u.rut, u.dv_rut), "m": u.correo, "rol": ROL_A_FRONT.get(u.rol, u.rol),
            "a": 1 if u.estado == "activo" else 0, "yo": 1 if u.pk == yo_id else 0}


def auditar(request, accion, entidad, ident, detalle):
    ip = (request.META.get("HTTP_X_FORWARDED_FOR", "").split(",")[0].strip() or request.META.get("REMOTE_ADDR", ""))[:45]
    Auditoria.objects.create(usuario=request.user, accion=accion, entidad_afectada=entidad,
                             id_entidad_afectada=ident, detalle=detalle[:1000], ip_origen=ip or None)


def aplicar_usuario(request, u, d, crear=False):
    """Copia al usuario solo los campos presentes en el JSON. Devuelve la lista de campos tocados."""
    yo, campos = request.user.pk, []
    if crear:
        for k in ("pn", "ap", "r", "m", "rol"):
            d[k]
    if "pn" in d or "ap" in d:
        pn, ap = (d.get("pn") or "").strip(), (d.get("ap") or "").strip()
        if len(pn) < 2 or len(ap) < 2:
            raise ValueError("Ingresa el primer nombre y el apellido paterno.")
        u.pnombre, u.apellidop = pn, ap
        u.snombre = (d.get("sn") or "").strip() or None
        u.apellidom = (d.get("am") or "").strip() or None
        campos.append("nombre")
    if "r" in d:
        rut, dv = split_rut(d["r"])
        if not rut_valido(rut, dv):
            raise ValueError("El RUT no es válido.")
        if Usuario.objects.filter(rut=rut, dv_rut=dv).exclude(pk=u.pk).exists():
            raise ValueError("Ese RUT ya está registrado.")
        u.rut, u.dv_rut = rut, dv
        campos.append("rut")
    if "m" in d:
        m = d["m"].strip().lower()
        validate_email(m)
        if Usuario.objects.filter(correo__iexact=m).exclude(pk=u.pk).exists():
            raise ValueError("Ese correo ya está registrado.")
        u.correo = m
        campos.append("correo")
    if "rol" in d:
        rol = ROL_A_BD.get(d["rol"], d["rol"])
        if rol not in ROLES_OK:
            raise ValueError("Rol inválido.")
        if u.pk == yo and rol != "administrativo":
            raise ValueError("No puedes quitarte tu propio rol de administrador.")
        u.rol = rol
        u.is_staff = rol == "administrativo" or u.is_superuser
        campos.append("rol")
    if "a" in d:
        activo = bool(int(d["a"]))
        if u.pk == yo and not activo:
            raise ValueError("No puedes desactivar tu propia cuenta.")
        u.estado, u.is_active = ("activo" if activo else "inactivo"), activo
        campos.append("estado")
    pw = d.get("pw") or ""
    if crear and not pw:
        raise ValueError("Ingresa una contraseña.")
    if pw:
        validate_password(pw, u)
        u.set_password(pw)
        campos.append("contraseña")
    return campos


def _msg(e):
    if isinstance(e, ValidationError):
        return " ".join(e.messages)
    if isinstance(e, KeyError):
        return "Faltan datos obligatorios."
    return str(e) or "Datos inválidos."


@rol_requerido('administrativo')
@require_http_methods(["GET", "POST"])
def api_usuarios(request):
    if request.method == "GET":
        return JsonResponse({"usuarios": [usuario_json(u, request.user.pk)
                                          for u in Usuario.objects.order_by("apellidop", "pnombre")]})
    try:
        d = json.loads(request.body or "{}")
        with transaction.atomic():
            u = Usuario()
            aplicar_usuario(request, u, d, crear=True)
            u.save()
            auditar(request, "creacion", "usuario", u.pk, "Usuario creado con rol %s" % u.rol)
    except (KeyError, ValueError, ValidationError) as e:
        return err(_msg(e))
    return JsonResponse({"usuario": usuario_json(u, request.user.pk)}, status=201)


@rol_requerido('administrativo')
@require_POST
def api_usuario(request, pk):
    u = get_object_or_404(Usuario, pk=pk)
    try:
        d = json.loads(request.body or "{}")
        with transaction.atomic():
            campos = aplicar_usuario(request, u, d)
            u.save()
            auditar(request, "modificacion", "usuario", u.pk, "Campos modificados: " + ", ".join(campos))
        if "contraseña" in campos and u.pk == request.user.pk:
            update_session_auth_hash(request, u)      # no cerrar la sesión del propio admin
    except (KeyError, ValueError, ValidationError) as e:
        return err(_msg(e))
    return JsonResponse({"usuario": usuario_json(u, request.user.pk)})


@rol_requerido('administrativo')
@require_POST
def api_usuario_eliminar(request, pk):
    u = get_object_or_404(Usuario, pk=pk)
    if u.pk == request.user.pk:
        return err("No puedes eliminar tu propia cuenta.", 409)
    if (Ficha.objects.filter(usuario=u).exists() or Archivo.objects.filter(usuario=u).exists()
            or Auditoria.objects.filter(usuario=u).exists() or Paciente.objects.filter(usuario=u).exists()):
        return err("Este usuario tiene pacientes, fichas, archivos o registros de auditoría asociados. "
                   "Eliminarlo los borraría o los dejaría huérfanos: desactívalo en su lugar.", 409)
    with transaction.atomic():
        nombre = "%s %s" % (u.pnombre, u.apellidop)
        ident = u.pk
        u.delete()
        auditar(request, "eliminacion", "usuario", ident, "Usuario eliminado: " + nombre)
    return JsonResponse({"ok": True})


# ---------------------------------------------------------------------------
# Perfil propio (cualquier usuario con sesión) y registro de auditoría (auditor)
# ---------------------------------------------------------------------------
@login_required
@require_http_methods(["GET", "POST"])
def api_perfil(request):
    u = Usuario.objects.get(pk=request.user.pk)
    if request.method == "POST":
        try:
            # Solo nombre y correo: nadie puede cambiarse el rol, el estado ni el RUT desde aquí
            d = {k: v for k, v in json.loads(request.body or "{}").items() if k in ("pn", "sn", "ap", "am", "m")}
            with transaction.atomic():
                campos = aplicar_usuario(request, u, d)
                if campos:
                    u.save()
                    auditar(request, "modificacion", "usuario", u.pk, "Perfil propio — campos modificados: " + ", ".join(campos))
        except (KeyError, ValueError, ValidationError) as e:
            return err(_msg(e))
    return JsonResponse({"usuario": usuario_json(u, u.pk)})


ENT_NOMBRE = {"usuario": "Usuario", "ficha": "Ficha", "paciente": "Paciente", "archivo": "Archivo",
              "sesion": "Sesión", "auditoria": "Registro de auditoría", "respaldo": "Respaldo"}


def _fila_auditoria(a):
    reg = ENT_NOMBRE.get(a.entidad_afectada, a.entidad_afectada)
    if a.id_entidad_afectada:
        reg += " #%s" % a.id_entidad_afectada
    if a.detalle:
        reg += " — " + a.detalle
    return {"id": a.pk, "u": "%s %s" % (a.usuario.pnombre, a.usuario.apellidop), "ro": a.usuario.rol,
            "a": a.accion, "r": reg, "f": timezone.localtime(a.fecha_hora).isoformat(), "ip": a.ip_origen or "—"}


@rol_requerido('auditor')
@require_http_methods(["GET"])
def api_auditoria(request):
    auditar(request, "acceso", "auditoria", None, "Consulta del registro de auditoría")
    qs = Auditoria.objects.select_related("usuario").order_by("-fecha_hora", "-pk")
    return JsonResponse({"registros": [_fila_auditoria(a) for a in qs[:1000]], "total": qs.count()})


@rol_requerido('auditor')
@require_http_methods(["GET"])
def api_auditoria_exportar(request):
    seguro = lambda v: ("'" + v) if isinstance(v, str) and v and v[0] in "=+-@" else v   # evita fórmulas en Excel
    resp = HttpResponse(content_type="text/csv; charset=utf-8")
    resp["Content-Disposition"] = 'attachment; filename="auditoria_%s.csv"' % timezone.localtime().strftime("%Y%m%d_%H%M")
    resp.write("\ufeff")
    w = csv.writer(resp)
    w.writerow(["ID", "Fecha y hora", "Usuario", "Rol", "Acción", "Registro", "IP origen"])
    n = 0
    for a in Auditoria.objects.select_related("usuario").order_by("-fecha_hora", "-pk").iterator():
        f = _fila_auditoria(a)
        w.writerow([a.pk, timezone.localtime(a.fecha_hora).strftime("%Y-%m-%d %H:%M:%S")] +
                   [seguro(x) for x in (f["u"], f["ro"], f["a"], f["r"], f["ip"])])
        n += 1
    auditar(request, "exportacion", "auditoria", None, "Exportación del registro de auditoría (%d registros)" % n)
    return resp


# ---------------------------------------------------------------------------
# Códigos de un solo uso por correo: confirmar cuenta de paciente y recuperar contraseña
# ---------------------------------------------------------------------------
log = logging.getLogger(__name__)
VIDA_CODIGO = 10        # minutos de validez
MAX_INTENTOS = 5        # intentos fallidos antes de invalidar el código
ESPERA_REENVIO = 60     # segundos mínimos entre un código y el siguiente
MSG_CODIGO = "El código no es válido o venció. Pide uno nuevo."
CORREO = {
    "registro": ("Confirma tu correo — Hospital Aquiles Miro", "Usa este código para confirmar tu correo y terminar de crear tu cuenta."),
    "recuperacion": ("Código para recuperar tu contraseña — Hospital Aquiles Miro", "Usa este código para crear una nueva contraseña."),
}


def _hash_codigo(correo, proposito, codigo):
    return hmac.new(settings.SECRET_KEY.encode(), f"{correo}|{proposito}|{codigo}".encode(), "sha256").hexdigest()


def _enviar_codigo(correo, proposito):
    """Genera un código de 6 dígitos (guarda solo su hash) y lo envía. Si ya se envió uno hace menos de
    un minuto no manda otro (el anterior sigue valiendo). Lanza excepción si el correo no se pudo enviar."""
    ahora = timezone.now()
    previo = CodigoCorreo.objects.filter(correo=correo, proposito=proposito).first()
    if previo and (ahora - previo.creado).total_seconds() < ESPERA_REENVIO:
        return False
    CodigoCorreo.objects.filter(correo=correo, proposito=proposito).delete()
    codigo = f"{secrets.randbelow(10 ** 6):06d}"
    c = CodigoCorreo.objects.create(correo=correo, proposito=proposito, expira=ahora + timedelta(minutes=VIDA_CODIGO),
                                    codigo_hash=_hash_codigo(correo, proposito, codigo))
    asunto, intro = CORREO[proposito]
    try:
        send_mail(asunto, f"{intro}\n\nTu código es: {codigo}\n\nVence en {VIDA_CODIGO} minutos y solo sirve una vez.\n"
                          "Si tú no lo pediste, ignora este mensaje: nadie puede entrar a tu cuenta sin este código.\n\n"
                          "Hospital Aquiles Miro", None, [correo])
    except Exception:
        c.delete()
        raise
    return True


def _codigo_ok(correo, proposito, codigo):
    c = CodigoCorreo.objects.filter(correo=correo, proposito=proposito).first()
    if not c or c.expira < timezone.now() or c.intentos >= MAX_INTENTOS:
        return False
    if not hmac.compare_digest(c.codigo_hash, _hash_codigo(correo, proposito, str(codigo).strip())):
        c.intentos += 1
        c.save(update_fields=["intentos"])
        return False
    c.delete()      # un solo uso
    return True


def _correo_de(d):
    return str(d.get("e", "")).strip().lower()


@require_POST
def api_confirmar_correo(request):
    d = _json_body(request)
    email = _correo_de(d)
    u = Usuario.objects.filter(correo__iexact=email, estado="pendiente").first()
    if not u or not _codigo_ok(email, "registro", d.get("c", "")):
        return err(MSG_CODIGO)
    u.estado, u.is_active = "activo", True
    u.save(update_fields=["estado", "is_active"])
    nac, pend = None, request.session.pop("pend_fn", None)
    if pend and pend.get("e") == email:
        try:
            nac = date.fromisoformat(pend["fn"])
        except (KeyError, ValueError):
            pass
    asegurar_paciente(u, nac)   # guarda al paciente en la tabla paciente (si el hospital ya lo tenía, no se duplica)
    Auditoria.objects.create(usuario=u, accion="modificacion", entidad_afectada="usuario", id_entidad_afectada=u.pk,
                             detalle="Correo confirmado: cuenta de paciente activada", ip_origen=_ip(request) or None)
    return JsonResponse({"ok": True})


@require_POST
def api_reenviar_codigo(request):
    email = _correo_de(_json_body(request))
    if Usuario.objects.filter(correo__iexact=email, estado="pendiente").exists():
        try:
            _enviar_codigo(email, "registro")
        except Exception:
            log.exception("No se pudo reenviar el código de confirmación")
            return err("No pudimos enviar el correo. Intenta de nuevo en unos minutos.", 502)
    return JsonResponse({"ok": True})     # misma respuesta exista o no la cuenta


@require_POST
def api_recuperar(request):
    email = _correo_de(_json_body(request))
    try:
        validate_email(email)
    except ValidationError:
        return err("Escribe un correo válido.")
    if Usuario.objects.filter(correo__iexact=email, estado="activo", is_active=True).exists():
        try:
            _enviar_codigo(email, "recuperacion")
        except Exception:
            log.exception("No se pudo enviar el código de recuperación")
    return JsonResponse({"ok": True})     # misma respuesta exista o no la cuenta (no revela quién está registrado)


@require_POST
def api_recuperar_confirmar(request):
    d = _json_body(request)
    email, pw = _correo_de(d), str(d.get("pw", ""))
    u = Usuario.objects.filter(correo__iexact=email, estado="activo", is_active=True).first()
    if not u:
        return err(MSG_CODIGO)
    if not 8 <= len(pw) <= 64:
        return err("La contraseña debe tener entre 8 y 64 caracteres.")
    try:
        validate_password(pw, u)
    except ValidationError as e:
        return err(" ".join(e.messages))
    if not _codigo_ok(email, "recuperacion", d.get("c", "")):
        return err(MSG_CODIGO)
    u.set_password(pw)
    u.save(update_fields=["password"])
    Auditoria.objects.create(usuario=u, accion="modificacion", entidad_afectada="usuario", id_entidad_afectada=u.pk,
                             detalle="Contraseña restablecida con código enviado al correo", ip_origen=_ip(request) or None)
    return JsonResponse({"ok": True})
