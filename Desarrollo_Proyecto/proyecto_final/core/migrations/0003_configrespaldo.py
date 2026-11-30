from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0002_codigocorreo'),
    ]

    operations = [
        migrations.CreateModel(
            name='ConfigRespaldo',
            fields=[
                ('id', models.PositiveSmallIntegerField(default=1, primary_key=True, serialize=False)),
                ('activo', models.BooleanField(default=False)),
                ('intervalo_min', models.PositiveIntegerField(default=1440)),
                ('proxima_ejecucion', models.DateTimeField(blank=True, null=True)),
                ('ultima_ejecucion', models.DateTimeField(blank=True, null=True)),
                ('clave_hash', models.CharField(blank=True, default='', max_length=255)),
                ('intentos_fallidos', models.PositiveSmallIntegerField(default=0)),
                ('bloqueado_hasta', models.DateTimeField(blank=True, null=True)),
                ('actualizado', models.DateTimeField(auto_now=True)),
                ('usuario', models.ForeignKey(blank=True, db_column='id_usuario', null=True, on_delete=django.db.models.deletion.SET_NULL, to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'db_table': 'config_respaldo',
            },
        ),
    ]
