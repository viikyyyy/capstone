# core/urls.py

from django.urls import path
from . import views
from backups import views_respaldo

urlpatterns = [
    path('', views.inicio, name='inicio'),
    path('login_medico/', views.loginmed, name='login_med'),
    path('login_paciente/', views.loginpac, name='login_pac'),
    path('logout/', views.logout_view, name='logout'),
    path('ping/', views.ping, name='ping'),

    path('lobby_medico/', views.lobby_medico_view, name='lobby_medico'),
    path('lobby_auditor/', views.lobby_auditor_view, name='lobby_auditor'),
    path('lobby_admin/', views.lobby_admin_view, name='lobby_admin'),
    path('lobby_paciente/', views.lobby_paciente_view, name='lobby_paciente'),

    path('api/pacientes/', views.api_pacientes, name='api_pacientes'),
    path('api/pacientes/importar/', views.api_pacientes_importar),
    path('api/pacientes/<int:pk>/', views.api_paciente),

    path("api/pacientes/archivos/", views.api_archivos),
    path("api/pacientes/archivos/<int:pk>/", views.api_archivo_descargar),

    path('api/usuarios/', views.api_usuarios, name='api_usuarios'),
    path('api/usuarios/<int:pk>/', views.api_usuario),
    path('api/usuarios/<int:pk>/eliminar/', views.api_usuario_eliminar),

    path('api/perfil/', views.api_perfil, name='api_perfil'),
    path('api/registro_paciente/', views.api_registro_paciente, name='api_registro_paciente'),
    path('api/confirmar_correo/', views.api_confirmar_correo, name='api_confirmar_correo'),
    path('api/reenviar_codigo/', views.api_reenviar_codigo, name='api_reenviar_codigo'),
    path('api/recuperar/', views.api_recuperar, name='api_recuperar'),
    path('api/recuperar/confirmar/', views.api_recuperar_confirmar, name='api_recuperar_confirmar'),
    path('api/mi/perfil/', views.api_mi_perfil, name='api_mi_perfil'),
    path('api/mi/resumen/', views.api_mi_resumen, name='api_mi_resumen'),
    path('api/mi/archivos/<int:pk>/', views.api_mi_archivo, name='api_mi_archivo'),
    path('api/auditoria/', views.api_auditoria, name='api_auditoria'),
    path('api/auditoria/exportar/', views.api_auditoria_exportar),

    # Respaldo espejo PostgreSQL -> Azure SQL (solo auditor)
    path('api/respaldo/', views_respaldo.api_respaldo, name='api_respaldo'),
    path('api/respaldo/probar/', views_respaldo.api_respaldo_probar, name='api_respaldo_probar'),
]
