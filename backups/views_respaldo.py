from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.http import require_http_methods, require_POST

from . import planificador
from . import respaldo
from core.models import ConfigRespaldo
from core.views import rol_requerido, auditar, err


def _iso(dt):
    return timezone.localtime(dt).isoformat() if dt else None


@rol_requerido('auditor')
@require_http_methods(["GET"])
def api_respaldo(request):
    try:
        c = ConfigRespaldo.objects.filter(pk=1).first()
    except Exception:
        c = None
    return JsonResponse({
        "configurado": respaldo.configurado(),
        "faltan": respaldo.faltantes(),
        "destino": respaldo.destino_texto() if respaldo.configurado() else "",
        "en_curso": respaldo.en_curso(),
        "historial": respaldo.historial(),
        "cada_horas": planificador.CADA_MIN // 60,
        "proxima": _iso(c.proxima_ejecucion) if c else None,
        "ultima": _iso(c.ultima_ejecucion) if c else None,
    })


@rol_requerido('auditor')
@require_POST
def api_respaldo_probar(request):
    ok, msg = respaldo.probar_conexion()
    auditar(request, "acceso", "respaldo", None, "Prueba de conexión con Azure SQL: " + ("correcta" if ok else "fallida"))
    return JsonResponse({"mensaje": msg}) if ok else err(msg, 400)
