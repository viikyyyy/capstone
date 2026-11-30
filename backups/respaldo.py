# Respaldo de la BD de PostgreSQL hacia Azure SQL.
# Copia todas las tablas (menos las de EXCLUIR_TABLAS) y revisa que cuadren las filas.
# Los archivos adjuntos ya estan en Azure (ver core/almacen.py), aca solo se revisa el hash.
import hashlib
import json
import logging
import threading
import uuid
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from django.apps import apps
from django.conf import settings
from django.core.files.storage import default_storage
from django.db import connection, connections, transaction
from django.utils import timezone

from core.models import Archivo, Auditoria, Backup

log = logging.getLogger(__name__)

# tablas que no se copian
EXCLUIR_TABLAS = {"django_session", "config_respaldo"}
# minutos antes de dar por colgado un respaldo
MINUTOS_MAX = 30
LOTE = 500
TABLA_ARCHIVOS = "archivo_contenido"
CHUNK = 1024 * 1024  # 1 MB
PLACEHOLDER = "COMPLETAR"


# --- config ---
def _cfg():
    g = lambda n, d="": getattr(settings, n, d) or d
    return {
        "server": str(g("AZURE_SQL_SERVER")).strip(),
        "database": str(g("AZURE_SQL_DATABASE")).strip(),
        "user": str(g("AZURE_SQL_USER")).strip(),
        "password": str(g("AZURE_SQL_PASSWORD")),
        "port": str(g("AZURE_SQL_PORT", "1433")),
    }


def simulando():
    # modo prueba, no manda nada a Azure
    return bool(getattr(settings, "AZURE_SQL_SIMULAR", False))


def faltantes():
    if simulando():
        return []
    c = _cfg()
    return [k for k in ("server", "database", "user", "password")
            if not c[k] or PLACEHOLDER in c[k].upper()]


def configurado():
    return not faltantes()


def destino_texto():
    if simulando():
        return "SIMULACIÓN (no se envía a Azure)"
    c = _cfg()
    return ("Azure SQL: %s / %s" % (c["server"], c["database"]))[:255]


def _conectar():
    import pymssql  # aca para que el sitio funcione aunque no este instalado
    c = _cfg()
    return pymssql.connect(server=c["server"], user=c["user"], password=c["password"],
                           database=c["database"], port=c["port"], login_timeout=60, timeout=600,
                           encryption="require", autocommit=False, appname="LifeGuard-Respaldo")


def probar_conexion():
    if simulando():
        return True, ("Modo simulación activo: no se conecta a Azure. Para el respaldo real, completa azure_local.py "
                      "y cambia AZURE_SQL_SIMULAR a False.")
    if not configurado():
        return False, "Faltan parámetros de Azure por completar: " + ", ".join(faltantes()) + "."
    try:
        cn = _conectar()
    except ImportError:
        return False, "Falta instalar la librería: ejecuta  pip install pymssql  en el entorno virtual."
    except Exception as e:
        return False, "No se pudo conectar a Azure SQL: %s" % _limpio(e)
    try:
        cur = cn.cursor()
        cur.execute("SELECT DB_NAME()")
        nombre = cur.fetchone()[0]
        return True, "Conexión correcta con la base «%s»." % nombre
    except Exception as e:
        return False, "Conectó, pero falló la consulta de prueba: %s" % _limpio(e)
    finally:
        cn.close()


def _limpio(e):
    # saca la clave del mensaje de error por si acaso
    txt = " ".join(str(e).split())
    pw = _cfg()["password"]
    if pw:
        txt = txt.replace(pw, "***")
    return txt[:600]


# --- tablas ---
def modelos_a_copiar():
    ms = [m for m in apps.get_models(include_auto_created=True)
          if m._meta.managed and not m._meta.proxy and m._meta.db_table not in EXCLUIR_TABLAS]
    return sorted(ms, key=lambda m: m._meta.db_table)


def _base(f):
    # si es FK busca el campo real
    while getattr(f, "is_relation", False) and getattr(f, "target_field", None) is not None:
        f = f.target_field
    return f


def tipo_sql(f):
    b = _base(f)
    t = b.get_internal_type()
    if t in ("AutoField",):
        return "INT"
    if t in ("BigAutoField",):
        return "BIGINT"
    if t in ("SmallAutoField", "SmallIntegerField", "PositiveSmallIntegerField"):
        return "SMALLINT" if t != "PositiveSmallIntegerField" else "INT"
    if t in ("IntegerField", "PositiveIntegerField"):
        return "BIGINT" if t == "PositiveIntegerField" else "INT"
    if t in ("BigIntegerField", "PositiveBigIntegerField"):
        return "BIGINT"
    if t == "BooleanField":
        return "BIT"
    if t == "DateTimeField":
        return "DATETIMEOFFSET(6)"
    if t == "DateField":
        return "DATE"
    if t == "TimeField":
        return "TIME(6)"
    if t == "DecimalField":
        return "DECIMAL(%d,%d)" % (b.max_digits, b.decimal_places)
    if t == "FloatField":
        return "FLOAT"
    if t == "BinaryField":
        return "VARBINARY(MAX)"
    if t == "UUIDField":
        return "NVARCHAR(36)"
    if t == "GenericIPAddressField":
        return "NVARCHAR(45)"
    if t in ("CharField", "EmailField", "SlugField", "URLField", "FileField", "FilePathField", "ImageField"):
        n = getattr(b, "max_length", None)
        return "NVARCHAR(%d)" % n if n and n <= 4000 else "NVARCHAR(MAX)"
    return "NVARCHAR(MAX)"


def _q(nombre):
    return "[" + nombre.replace("]", "]]") + "]"


def ddl(modelo):
    tabla = modelo._meta.db_table
    cols = []
    for f in modelo._meta.local_concrete_fields:
        defin = "%s %s" % (_q(f.column), tipo_sql(f))
        if f.primary_key and f.get_internal_type() in ("AutoField", "BigAutoField", "SmallAutoField"):
            defin += " IDENTITY(1,1)"
        defin += " NOT NULL" if (not f.null or f.primary_key) else " NULL"
        cols.append(defin)
    pks = [_q(f.column) for f in modelo._meta.local_concrete_fields if f.primary_key]
    if pks:
        cols.append("CONSTRAINT %s PRIMARY KEY (%s)" % (_q("pk_" + tabla), ", ".join(pks)))
    return ("DROP TABLE IF EXISTS %s" % _q(tabla),
            "CREATE TABLE %s (\n  %s\n)" % (_q(tabla), ",\n  ".join(cols)))


def _tiene_identidad(modelo):
    pk = modelo._meta.pk
    return pk is not None and pk.get_internal_type() in ("AutoField", "BigAutoField", "SmallAutoField")


def _valor(v):
    if v is None or isinstance(v, (bool, int, float, Decimal, str, bytes)):
        return v
    if isinstance(v, (datetime, date, time)):
        return v.isoformat()
    if isinstance(v, uuid.UUID):
        return str(v)
    if isinstance(v, memoryview):
        return bytes(v)
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, timedelta):
        return int(v.total_seconds() * 1_000_000)
    return str(v)


# --- copia ---
def _copiar_tabla(cur_az, modelo):
    tabla = modelo._meta.db_table
    campos = list(modelo._meta.local_concrete_fields)
    drop, create = ddl(modelo)
    cur_az.execute(drop)
    cur_az.execute(create)

    ident = _tiene_identidad(modelo)
    if ident:
        cur_az.execute("SET IDENTITY_INSERT %s ON" % _q(tabla))
    insert = "INSERT INTO %s (%s) VALUES (%s)" % (
        _q(tabla), ", ".join(_q(f.column) for f in campos), ", ".join(["%s"] * len(campos)))

    n = 0
    orden = ", ".join(connection.ops.quote_name(f.column) for f in modelo._meta.local_concrete_fields if f.primary_key)
    sel = "SELECT %s FROM %s%s" % (", ".join(connection.ops.quote_name(f.column) for f in campos),
                                   connection.ops.quote_name(tabla), (" ORDER BY " + orden) if orden else "")
    with connection.cursor() as cur_pg:
        cur_pg.execute(sel)
        while True:
            filas = cur_pg.fetchmany(LOTE)
            if not filas:
                break
            cur_az.executemany(insert, [tuple(_valor(v) for v in fila) for fila in filas])
            n += len(filas)
    if ident:
        cur_az.execute("SET IDENTITY_INSERT %s OFF" % _q(tabla))

    cur_az.execute("SELECT COUNT(*) FROM %s" % _q(tabla))
    en_azure = cur_az.fetchone()[0]
    if en_azure != n:
        raise RuntimeError("Verificación fallida en la tabla %s: PostgreSQL %d filas, Azure %d filas." % (tabla, n, en_azure))
    return n


def asegurar_tabla_archivos(cur):
    cur.execute(
        "IF OBJECT_ID(N'dbo.%(t)s', N'U') IS NULL CREATE TABLE [%(t)s] (\n"
        "  [id_blob] CHAR(32) NOT NULL,\n  [nombre_archivo] NVARCHAR(255) NULL,\n"
        "  [tamano_bytes] BIGINT NOT NULL,\n  [hash_sha256] CHAR(64) NOT NULL,\n"
        "  [fecha_carga] DATETIMEOFFSET NOT NULL DEFAULT SYSDATETIMEOFFSET(),\n"
        "  [contenido] VARBINARY(MAX) NOT NULL,\n"
        "  CONSTRAINT [pk_%(t)s] PRIMARY KEY ([id_blob])\n)" % {"t": TABLA_ARCHIVOS})


def _verificar_archivos(cur):
    # revisa que cada archivo este en Azure con el mismo hash
    asegurar_tabla_archivos(cur)
    cur.execute("SELECT [id_blob], DATALENGTH([contenido]), CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', [contenido]), 2) "
                "FROM [%s]" % TABLA_ARCHIVOS)
    en_azure = {f[0]: (f[1], (f[2] or "").lower()) for f in cur.fetchall()}
    n, total, avisos = 0, 0, []
    for a in Archivo.objects.order_by("pk").iterator():
        if not (a.url_storage or "").startswith("azure:"):
            avisos.append("sigue en disco, falta migrar: %s (#%d)" % (a.nombre_archivo, a.pk))
            continue
        got = en_azure.get(a.url_storage[len("azure:"):])
        if not got:
            avisos.append("falta en Azure: %s (#%d)" % (a.nombre_archivo, a.pk))
        elif got[1] != (a.hash_integridad or "").lower() or (a.tamano_bytes is not None and got[0] != a.tamano_bytes):
            avisos.append("no coincide con el original: %s (#%d)" % (a.nombre_archivo, a.pk))
        else:
            n += 1
            total += got[0]
    return n, total, avisos


def _copiar_archivos(cur):
    # solo se usa en modo simulacion
    t = _q(TABLA_ARCHIVOS)
    cur.execute("DROP TABLE IF EXISTS %s" % t)
    cur.execute(
        "CREATE TABLE %s (\n"
        "  [id_archivo] INT NOT NULL,\n  [nombre_archivo] NVARCHAR(255) NOT NULL,\n"
        "  [tipo_archivo] NVARCHAR(30) NOT NULL,\n  [ruta_original] NVARCHAR(500) NOT NULL,\n"
        "  [hash_integridad] NVARCHAR(256) NOT NULL,\n  [hash_calculado] NVARCHAR(64) NULL,\n"
        "  [tamano_bytes] BIGINT NULL,\n  [estado] NVARCHAR(20) NOT NULL,\n"
        "  [contenido] VARBINARY(MAX) NULL,\n"
        "  CONSTRAINT [pk_archivo_contenido] PRIMARY KEY ([id_archivo])\n)" % t)
    cols = "[id_archivo],[nombre_archivo],[tipo_archivo],[ruta_original],[hash_integridad],[estado],[contenido]"
    n, total, avisos = 0, 0, []
    for a in Archivo.objects.order_by("pk").iterator():
        base = (a.pk, a.nombre_archivo, a.tipo_archivo, a.url_storage, a.hash_integridad)
        try:
            existe = default_storage.exists(a.url_storage)
        except Exception:
            existe = False
        if not existe:
            cur.execute("INSERT INTO %s (%s) VALUES (%%s,%%s,%%s,%%s,%%s,'faltante',NULL)" % (t, cols), base)
            avisos.append("falta en disco: %s (#%d)" % (a.nombre_archivo, a.pk))
            n += 1
            continue
        cur.execute("INSERT INTO %s (%s) VALUES (%%s,%%s,%%s,%%s,%%s,'pendiente',0x)" % (t, cols), base)
        h, size = hashlib.sha256(), 0
        with default_storage.open(a.url_storage, "rb") as fh:
            while True:
                trozo = fh.read(CHUNK)
                if not trozo:
                    break
                h.update(trozo)
                size += len(trozo)
                cur.execute("UPDATE %s SET [contenido] = [contenido] + %%s WHERE [id_archivo] = %%s" % t, (trozo, a.pk))
        # comparar hash
        cur.execute("SELECT DATALENGTH([contenido]), CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', [contenido]), 2) "
                    "FROM %s WHERE [id_archivo] = %%s" % t, (a.pk,))
        largo, hz = cur.fetchone()
        if largo != size or (hz or "").lower() != h.hexdigest():
            raise RuntimeError("Verificación fallida del archivo «%s» (#%d): el contenido en Azure no coincide." % (a.nombre_archivo, a.pk))
        igual = h.hexdigest() == (a.hash_integridad or "").lower()
        if not igual:
            avisos.append("distinto al hash original: %s (#%d)" % (a.nombre_archivo, a.pk))
        cur.execute("UPDATE %s SET [hash_calculado]=%%s, [tamano_bytes]=%%s, [estado]=%%s WHERE [id_archivo]=%%s" % t,
                    (h.hexdigest(), size, "ok" if igual else "hash_distinto", a.pk))
        total += size
        n += 1
    return n, total, avisos


class _CursorSimulado:
    # cursor falso para probar sin Azure
    def __init__(self):
        self.filas, self.hash, self.largo, self.ultima = {}, {}, {}, ("", None)

    @staticmethod
    def _tabla(q):
        return q.split("]")[0].split("[")[1]

    def execute(self, q, p=None):
        self.ultima = (q, p)
        if q.startswith("INSERT INTO [%s]" % TABLA_ARCHIVOS) and "0x" in q:
            self.hash[p[0]], self.largo[p[0]] = hashlib.sha256(), 0
        elif "SET [contenido] = [contenido] +" in q:
            self.hash[p[1]].update(p[0])
            self.largo[p[1]] += len(p[0])

    def executemany(self, q, filas):
        t = self._tabla(q)
        self.filas[t] = self.filas.get(t, 0) + len(filas)

    def fetchone(self):
        q, p = self.ultima
        if "DATALENGTH" in q:
            return (self.largo[p[0]], self.hash[p[0]].hexdigest().upper())
        return (self.filas.get(q.split("FROM [", 1)[1].split("]")[0], 0),)


def sincronizar():
    resumen = {}
    bytes_arch, avisos = 0, []
    sim = simulando()
    cn = None if sim else _conectar()
    try:
        cur = _CursorSimulado() if sim else cn.cursor()
        with transaction.atomic():
            if connection.vendor == "postgresql":
                with connection.cursor() as c:
                    c.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            for m in modelos_a_copiar():
                resumen[m._meta.db_table] = _copiar_tabla(cur, m)
            resumen[TABLA_ARCHIVOS], bytes_arch, avisos = (_copiar_archivos if sim else _verificar_archivos)(cur)
        if cn:
            cn.commit()
    except Exception:
        try:
            if cn:
                cn.rollback()
        except Exception:
            pass
        raise
    finally:
        if cn:
            cn.close()
    return resumen, bytes_arch, avisos


def _tamano_origen():
    try:
        with connection.cursor() as c:
            c.execute("SELECT pg_database_size(current_database())")
            return int(c.fetchone()[0])
    except Exception:
        return None


def _auditar(usuario_id, ip, backup_id, detalle):
    try:
        Auditoria.objects.create(usuario_id=usuario_id, accion="exportacion", entidad_afectada="respaldo",
                                 id_entidad_afectada=backup_id, detalle=detalle[:1000], ip_origen=(ip or None))
    except Exception:
        log.exception("No se pudo registrar la auditoría del respaldo")


def _actualizar_espejo(backup_id):
    if simulando():
        return
    try:
        b = Backup.objects.get(pk=backup_id)
        cn = _conectar()
        try:
            cur = cn.cursor()
            cur.execute("UPDATE [backup] SET [estado]=%s, [fecha_fin]=%s, [tamano_bytes]=%s, [mensaje_error]=%s WHERE [id_backup]=%s",
                        (b.estado, b.fecha_fin.isoformat() if b.fecha_fin else None, b.tamano_bytes, b.mensaje_error, backup_id))
            cn.commit()
        finally:
            cn.close()
    except Exception:
        log.exception("No se pudo actualizar la fila del respaldo en el espejo")


def _ejecutar(backup_id, usuario_id, ip, tipo="manual"):
    etq = "automático " if tipo == "automatico" else ""
    try:
        resumen, bytes_arch, avisos = sincronizar()
        total = sum(resumen.values())
        aviso = ("Completado con avisos en %d archivo(s): %s" % (len(avisos), "; ".join(avisos)))[:1000] if avisos else None
        Backup.objects.filter(pk=backup_id).update(estado="exitoso", fecha_fin=timezone.now(),
                                                   tamano_bytes=(_tamano_origen() or 0) + bytes_arch, mensaje_error=aviso)
        _auditar(usuario_id, ip, backup_id,
                 "Respaldo %s%scompletado: %d tablas, %d filas, %d archivos (%.1f MB)%s"
                 % (etq, "SIMULADO (sin enviar a Azure) " if simulando() else "a Azure SQL ", len(resumen), total, resumen.get(TABLA_ARCHIVOS, 0), bytes_arch / 1048576,
                    ", con %d aviso(s)" % len(avisos) if avisos else ""))
        _actualizar_espejo(backup_id)
    except Exception as e:
        log.exception("Falló el respaldo a Azure SQL")
        msg = _limpio(e)
        Backup.objects.filter(pk=backup_id).update(estado="fallido", fecha_fin=timezone.now(), mensaje_error=msg[:1000])
        _auditar(usuario_id, ip, backup_id, "Respaldo %sa Azure SQL fallido: " % etq + msg)
    finally:
        connections.close_all()


# --- para las vistas ---
def _cerrar_colgados():
    limite = timezone.now() - timedelta(minutes=MINUTOS_MAX)
    Backup.objects.filter(estado="en_progreso", fecha_inicio__lt=limite).update(
        estado="fallido", fecha_fin=timezone.now(), mensaje_error="El respaldo no terminó (servidor reiniciado o tiempo agotado).")


def en_curso():
    _cerrar_colgados()
    return Backup.objects.filter(estado="en_progreso").exists()


def iniciar(usuario_id, ip, tipo="manual"):
    # tipo: manual o automatico
    b = Backup.objects.create(tipo_backup=tipo, estado="en_progreso", fecha_inicio=timezone.now(),
                              destino=destino_texto())
    _auditar(usuario_id, ip, b.pk, "Inicio de respaldo %s hacia Azure SQL" % ("automático" if tipo == "automatico" else "manual"))
    threading.Thread(target=_ejecutar, args=(b.pk, usuario_id, ip, tipo), daemon=True, name="respaldo-azure").start()
    return b.pk


def historial(n=10):
    _cerrar_colgados()
    out = []
    for b in Backup.objects.order_by("-fecha_inicio", "-pk")[:n]:
        out.append({"id": b.pk, "tipo": b.tipo_backup, "estado": b.estado,
                    "inicio": timezone.localtime(b.fecha_inicio).isoformat(),
                    "fin": timezone.localtime(b.fecha_fin).isoformat() if b.fecha_fin else None,
                    "bytes": b.tamano_bytes, "destino": b.destino or "", "error": b.mensaje_error or ""})
    return out
