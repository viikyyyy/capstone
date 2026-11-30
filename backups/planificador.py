# Respaldo automatico cada 12 horas (corre en un hilo aparte).
# Tambien se puede usar: python manage.py respaldo_automatico
import logging
import threading
import time
from datetime import timedelta

from django.db import connections
from django.utils import timezone

from . import respaldo
from core.models import Backup, ConfigRespaldo, Usuario

log = logging.getLogger(__name__)
CADA_MIN = 720  # 12 horas
REINTENTO_MIN = 60
REVISAR_CADA = 30  # segundos
_hilo = None


def _usuario_para_auditoria():
    # usuario para dejar en la auditoria
    activos = Usuario.objects.filter(is_active=True).order_by("pk")
    u = (activos.filter(rol="auditor").first() or activos.filter(is_superuser=True).first()
         or activos.filter(rol="administrativo").first() or activos.first())
    return u.pk if u else None


def _toca(cfg, ahora):
    if cfg.proxima_ejecucion is None or cfg.proxima_ejecucion <= ahora:
        return True
    ult = Backup.objects.order_by("-fecha_inicio", "-pk").first()
    return bool(ult and ult.estado == "fallido" and ult.tipo_backup == "automatico" and ult.fecha_fin
                and ahora - ult.fecha_fin >= timedelta(minutes=REINTENTO_MIN))


def revisar():
    if not respaldo.configurado():
        return None
    ahora = timezone.now()
    cfg, _ = ConfigRespaldo.objects.get_or_create(pk=1, defaults={"activo": True, "intervalo_min": CADA_MIN})
    if not _toca(cfg, ahora) or respaldo.en_curso():
        return None
    uid = _usuario_para_auditoria()
    if uid is None:
        log.warning("Respaldo automático pendiente: no hay ningún usuario activo para registrar la auditoría")
        return None
    # para que no se lancen dos respaldos a la vez
    qs = ConfigRespaldo.objects.filter(pk=1)
    qs = qs.filter(proxima_ejecucion__isnull=True) if cfg.proxima_ejecucion is None else qs.filter(proxima_ejecucion=cfg.proxima_ejecucion)
    if not qs.update(activo=True, intervalo_min=CADA_MIN, proxima_ejecucion=ahora + timedelta(minutes=CADA_MIN),
                     ultima_ejecucion=ahora):
        return None
    return respaldo.iniciar(uid, "sistema", tipo="automatico")


def _bucle():
    time.sleep(10)
    avisado = False
    while True:
        try:
            revisar()
            avisado = False
        except Exception:
            if not avisado:
                log.exception("Planificador de respaldos")
                avisado = True
        finally:
            connections.close_all()
        time.sleep(REVISAR_CADA)


def iniciar():
    global _hilo
    if _hilo and _hilo.is_alive():
        return
    _hilo = threading.Thread(target=_bucle, daemon=True, name="planificador-respaldo")
    _hilo.start()
