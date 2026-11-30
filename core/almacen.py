"""
Almacenamiento de los archivos adjuntos (PDF, imágenes, etc.).

Los archivos se guardan DENTRO de Azure SQL, en la tabla `archivo_contenido` (columna VARBINARY(MAX)).
En PostgreSQL solo quedan los datos del archivo (nombre, tamaño, hash SHA-256) y en `url_storage` una
referencia con la forma  "azure:<id>".  Ya no se guardan en el disco del servidor.

Modo simulación (AZURE_SQL_SIMULAR = True en azure_local.py): como aún no hay Azure, los archivos se
siguen guardando en disco (carpeta archivos_privados) para poder probar el sitio. Al pasar al modo real
se migran con:  python manage.py migrar_pdfs_azure
"""
import hashlib
import uuid

from django.core.files.storage import default_storage

from backups import respaldo

PREFIJO = "azure:"
TABLA = "archivo_contenido"
CHUNK = respaldo.CHUNK


def en_azure(ruta):
    return bool(ruta) and ruta.startswith(PREFIJO)


def _trozos(f):
    if hasattr(f, "chunks"):
        yield from f.chunks(CHUNK)
        return
    while True:
        t = f.read(CHUNK)
        if not t:
            return
        yield t


def guardar_azure(f, sha256, tamano, nombre=""):
    """Sube el archivo a Azure SQL y verifica que quedó idéntico (SHA-256 calculado por Azure). Devuelve 'azure:<id>'."""
    clave = uuid.uuid4().hex
    t = "[%s]" % TABLA
    cn = respaldo._conectar()
    try:
        cur = cn.cursor()
        respaldo.asegurar_tabla_archivos(cur)
        cur.execute("INSERT INTO %s ([id_blob],[nombre_archivo],[tamano_bytes],[hash_sha256],[contenido]) "
                    "VALUES (%%s,%%s,%%s,%%s,0x)" % t, (clave, (nombre or "")[:255], tamano, sha256.lower()))
        for trozo in _trozos(f):
            cur.execute("UPDATE %s SET [contenido] = [contenido] + %%s WHERE [id_blob] = %%s" % t, (trozo, clave))
        cur.execute("SELECT DATALENGTH([contenido]), CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', [contenido]), 2) "
                    "FROM %s WHERE [id_blob] = %%s" % t, (clave,))
        largo, hz = cur.fetchone()
        if largo != tamano or (hz or "").lower() != sha256.lower():
            raise RuntimeError("El archivo quedó distinto en Azure (verificación SHA-256 fallida).")
        cn.commit()
    except Exception:
        try:
            cn.rollback()
        except Exception:
            pass
        raise
    finally:
        cn.close()
    return PREFIJO + clave


def guardar(f, nombre_ruta, sha256, tamano, nombre=""):
    """Guarda un archivo subido. Devuelve el valor para `url_storage`."""
    if respaldo.simulando():
        return default_storage.save(nombre_ruta, f)
    return guardar_azure(f, sha256, tamano, nombre)


def leer(ruta):
    """Devuelve los bytes del archivo, o None si no existe."""
    if not en_azure(ruta):
        if not default_storage.exists(ruta):
            return None
        with default_storage.open(ruta, "rb") as fh:
            return fh.read()
    cn = respaldo._conectar()
    try:
        cur = cn.cursor()
        respaldo.asegurar_tabla_archivos(cur)
        cur.execute("SELECT [contenido] FROM [%s] WHERE [id_blob] = %%s" % TABLA, (ruta[len(PREFIJO):],))
        fila = cur.fetchone()
        return bytes(fila[0]) if fila and fila[0] is not None else None
    finally:
        cn.close()


def eliminar(ruta):
    if not en_azure(ruta):
        default_storage.delete(ruta)
        return
    cn = respaldo._conectar()
    try:
        cur = cn.cursor()
        cur.execute("DELETE FROM [%s] WHERE [id_blob] = %%s" % TABLA, (ruta[len(PREFIJO):],))
        cn.commit()
    finally:
        cn.close()
