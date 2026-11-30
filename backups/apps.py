import os
import sys

from django.apps import AppConfig


class BackupsConfig(AppConfig):
    name = 'backups'

    def ready(self):
        # iniciar el respaldo automatico solo con el servidor
        arg = " ".join(sys.argv).lower()
        if "runserver" in arg:
            iniciar = os.environ.get("RUN_MAIN") == "true" or "--noreload" in arg
        else:
            iniciar = any(k in arg for k in ("gunicorn", "uwsgi", "daphne", "uvicorn", "hypercorn"))
        if iniciar:
            from . import planificador
            planificador.iniciar()
