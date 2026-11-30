from django.db import models
from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin

class UsuarioManager(BaseUserManager):
    def create_user(self, correo, password=None, **extra_fields):
        if not correo:
            raise ValueError('El usuario debe tener un correo electrónico')
        correo = self.normalize_email(correo)
        user = self.model(correo=correo, **extra_fields)
        user.set_password(password) 
        user.save(using=self._db)
        return user

    def create_superuser(self, correo, password=None, **extra_fields):
        extra_fields.setdefault('is_staff', True)
        extra_fields.setdefault('is_superuser', True)
        extra_fields.setdefault('rol', 'administrativo')
        return self.create_user(correo, password, **extra_fields)

class Usuario(AbstractBaseUser, PermissionsMixin):
    ROLES = [
        ("medico", "Médico"),
        ("administrativo", "Administrativo"),
        ("paciente", "Paciente"),
        ("auditor", "Auditor"),
    ]

    # campos propios 
    id_usuario = models.AutoField(primary_key=True)
    rut = models.IntegerField()
    dv_rut = models.CharField(max_length=1)
    pnombre = models.CharField(max_length=255)
    snombre = models.CharField(max_length=255, blank=True, null=True)
    apellidop = models.CharField(max_length=255)
    apellidom = models.CharField(max_length=255, blank=True, null=True)
    correo = models.EmailField(unique=True, max_length=255)
    rol = models.CharField(max_length=20, choices=ROLES) 
    estado = models.CharField(max_length=20, default="activo")
    fecha_creacion = models.DateTimeField(auto_now_add=True)

    # Campos de permisos para Django / Admin
    is_staff = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)

    # Configuración de inicio de sesión
    USERNAME_FIELD = 'correo'
    REQUIRED_FIELDS = ['rut', 'dv_rut', 'pnombre', 'apellidop']

    objects = UsuarioManager()

    class Meta:
        db_table = "usuario"
        constraints = [
            models.UniqueConstraint(fields=["rut", "dv_rut"], name="uq_usuario_rut"),
            models.CheckConstraint(
                condition=models.Q(rol__in=["medico", "administrativo", "paciente", "auditor"]),
                name="ck_usuario_rol",
            ),
        ]

    def __str__(self):
        return f"{self.pnombre} {self.apellidop} ({self.rol})"


class Paciente(models.Model):
    id_paciente = models.AutoField(primary_key=True)
    usuario = models.ForeignKey(
        Usuario, on_delete=models.SET_NULL, null=True, blank=True, db_column="id_usuario"
    )
    rut = models.IntegerField()
    dv_rut = models.CharField(max_length=1)
    pnombre = models.CharField(max_length=255)
    snombre = models.CharField(max_length=255, blank=True, null=True)
    apellidop = models.CharField(max_length=255)
    apellidom = models.CharField(max_length=255, blank=True, null=True)
    fecha_nacimiento = models.DateField()
    prevision = models.CharField(max_length=30, blank=True, null=True)
    fono = models.DecimalField(max_digits=12, decimal_places=0, blank=True, null=True)

    class Meta:
        db_table = "paciente"
        constraints = [
            models.UniqueConstraint(fields=["rut", "dv_rut"], name="uq_paciente_rut"),
        ]


class Ficha(models.Model):
    id_ficha = models.AutoField(primary_key=True)
    paciente = models.ForeignKey(Paciente, on_delete=models.CASCADE, db_column="id_paciente")
    usuario = models.ForeignKey(Usuario, on_delete=models.CASCADE, db_column="id_usuario")  # médico
    fecha_atencion = models.DateTimeField(auto_now_add=True)
    motivo_consulta = models.CharField(max_length=500, blank=True, null=True)
    diagnostico = models.CharField(max_length=1000, blank=True, null=True)
    tratamiento = models.CharField(max_length=1000, blank=True, null=True)
    observaciones = models.CharField(max_length=1000, blank=True, null=True)
    fecha_creacion = models.DateTimeField(auto_now_add=True)
    fecha_modificacion = models.DateTimeField(blank=True, null=True)

    class Meta:
        db_table = "ficha"


class Archivo(models.Model):
    TIPOS = [("examen", "Examen"), ("receta", "Receta"), ("imagen", "Imagen"), ("otro", "Otro")]

    id_archivo = models.AutoField(primary_key=True)
    ficha = models.ForeignKey(Ficha, on_delete=models.CASCADE, db_column="id_ficha")
    usuario = models.ForeignKey(Usuario, on_delete=models.CASCADE, db_column="id_usuario")  # quién lo subió
    tipo_archivo = models.CharField(max_length=30, choices=TIPOS)
    nombre_archivo = models.CharField(max_length=255)
    url_storage = models.CharField(max_length=500)
    hash_integridad = models.CharField(max_length=256)
    tamano_bytes = models.BigIntegerField(blank=True, null=True)
    fecha_carga = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "archivo"


class Auditoria(models.Model):
    ACCIONES = [
        ("acceso", "Acceso"), ("creacion", "Creación"),
        ("modificacion", "Modificación"), ("eliminacion", "Eliminación"),
        ("exportacion", "Exportación"),
    ]

    id_auditoria = models.BigAutoField(primary_key=True)
    usuario = models.ForeignKey(Usuario, on_delete=models.CASCADE, db_column="id_usuario")
    accion = models.CharField(max_length=30, choices=ACCIONES)
    entidad_afectada = models.CharField(max_length=50)
    id_entidad_afectada = models.IntegerField(blank=True, null=True)
    detalle = models.CharField(max_length=1000, blank=True, null=True)
    ip_origen = models.CharField(max_length=45, blank=True, null=True)
    fecha_hora = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "auditoria"


class Backup(models.Model):
    TIPOS = [("automatico", "Automático"), ("manual", "Manual")]
    ESTADOS = [("exitoso", "Exitoso"), ("fallido", "Fallido"), ("en_progreso", "En progreso")]

    id_backup = models.AutoField(primary_key=True)
    tipo_backup = models.CharField(max_length=20, choices=TIPOS)
    estado = models.CharField(max_length=20, choices=ESTADOS)
    fecha_inicio = models.DateTimeField()
    fecha_fin = models.DateTimeField(blank=True, null=True)
    tamano_bytes = models.BigIntegerField(blank=True, null=True)
    destino = models.CharField(max_length=255, blank=True, null=True)
    mensaje_error = models.CharField(max_length=1000, blank=True, null=True)

    class Meta:
        db_table = "backup"

class CodigoCorreo(models.Model):
    """Códigos de un solo uso por correo (confirmar cuenta / recuperar contraseña). Guarda solo el hash."""
    correo = models.EmailField(max_length=255)
    proposito = models.CharField(max_length=20)       # registro | recuperacion
    codigo_hash = models.CharField(max_length=64)
    expira = models.DateTimeField()
    intentos = models.PositiveSmallIntegerField(default=0)
    creado = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "codigo_correo"
        indexes = [models.Index(fields=["correo", "proposito"])]


class ConfigRespaldo(models.Model):
    """Configuración del respaldo automático (una sola fila, id=1). La clave de configuración se guarda con hash."""
    id = models.PositiveSmallIntegerField(primary_key=True, default=1)
    activo = models.BooleanField(default=False)
    intervalo_min = models.PositiveIntegerField(default=1440)      # cada cuántos minutos se respalda
    proxima_ejecucion = models.DateTimeField(blank=True, null=True)
    ultima_ejecucion = models.DateTimeField(blank=True, null=True)
    clave_hash = models.CharField(max_length=255, blank=True, default="")   # contraseña de configuración (hash)
    usuario = models.ForeignKey(Usuario, on_delete=models.SET_NULL, null=True, blank=True, db_column="id_usuario")
    intentos_fallidos = models.PositiveSmallIntegerField(default=0)
    bloqueado_hasta = models.DateTimeField(blank=True, null=True)
    actualizado = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "config_respaldo"
