from django.contrib import admin  # type: ignore[reportMissingImports]
from .models import Usuario, Paciente, Ficha, Archivo, Auditoria, Backup

# Register your models here.

@admin.register(Usuario)
class UsuarioAdmin(admin.ModelAdmin):
    list_display = ("id_usuario", "rut", "dv_rut", "pnombre", "apellidop", "correo", "rol", "estado")
    list_filter = ("rol", "estado")
    search_fields = ("rut", "correo", "pnombre", "apellidop")


@admin.register(Paciente)
class PacienteAdmin(admin.ModelAdmin):
    list_display = ("id_paciente", "rut", "dv_rut", "pnombre", "apellidop", "fecha_nacimiento", "prevision")
    search_fields = ("rut", "pnombre", "apellidop")


@admin.register(Ficha)
class FichaAdmin(admin.ModelAdmin):
    list_display = ("id_ficha", "paciente", "usuario", "fecha_atencion", "motivo_consulta")
    list_filter = ("fecha_atencion",)


@admin.register(Archivo)
class ArchivoAdmin(admin.ModelAdmin):
    list_display = ("id_archivo", "ficha", "tipo_archivo", "nombre_archivo", "tamano_bytes", "fecha_carga")
    list_filter = ("tipo_archivo",)


@admin.register(Auditoria)
class AuditoriaAdmin(admin.ModelAdmin):
    list_display = ("id_auditoria", "usuario", "accion", "entidad_afectada", "ip_origen", "fecha_hora")
    list_filter = ("accion", "entidad_afectada")
    search_fields = ("entidad_afectada", "detalle")


@admin.register(Backup)
class BackupAdmin(admin.ModelAdmin):
    list_display = ("id_backup", "tipo_backup", "estado", "fecha_inicio", "destino")
    list_filter = ("tipo_backup", "estado")