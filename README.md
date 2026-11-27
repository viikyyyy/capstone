# LifeGuard B'UP

Plataforma web segura para la gestión de fichas clínicas electrónicas, desarrollada por **SixVcompany** para el **Hospital Aquiles Miro** (Proyecto Capstone_004D).

---

## Descripción del Proyecto

### ¿Qué hace?
LifeGuard B'UP permite digitalizar, administrar y auditar el ciclo de vida de las fichas clínicas electrónicas y sus documentos médicos adjuntos dentro de un entorno hospitalario.

### ¿A quién va dirigido?
Está diseñado para cuatro perfiles operativos dentro de una institución de salud:
* **Médicos:** Creación y consulta de fichas clínicas y carga de exámenes/adjuntos.
* **Administrativos:** Gestión de registros de pacientes y operación administrativa.
* **Pacientes:** Consulta de su propio historial clínico y descarga segura de documentos.
* **Auditores:** Supervisión de trazabilidad mediante registros de actividad inalterables.

### ¿Qué problema resuelve?
Aborda las deficiencias de seguridad, trazabilidad y rendimiento de los sistemas clínicos tradicionales:
* **Control de acceso estricto (RBAC):** Evita accesos no autorizados filtrando vistas y datos por rol en el servidor.
* **Trazabilidad inalterable:** Implementa un *audit log* de solo inserción que registra quién accede o modifica cada ficha, sin posibilidad de edición o borrado por ningún rol.
* **Optimización de base de datos:** Separa los archivos pesados de la base de datos relacional, almacenando únicamente su ruta y un *hash* de integridad (SHA-256) validado al subir y descargar.
* **Continuidad operativa:** Incorpora réplica en tiempo real y respaldos automatizados hacia un repositorio externo en la nube.

---

## Tecnologías Utilizadas

* **Lenguaje:** Python 3.11
* **Framework Backend:** Django 5.2 (API RESTful en JSON)
* **Frontend:** HTML5, CSS3, JavaScript (portales diferenciados por rol)
* **Base de Datos:** PostgreSQL 18 (administrada con pgAdmin 4)
* **Servicios Cloud y Externos:**
  * **Microsoft Azure:** Repositorio externo para respaldos automatizados y recuperación ante desastres.
  * **Brevo (SMTP/API):** Envío de códigos de verificación de un solo uso (OTP) por correo electrónico.
* **Seguridad e Infraestructura:** HTTPS, protección CSRF, contraseñas con hash PBKDF2-SHA256, validación de RUT (Módulo 11), cierre de sesión automático por inactividad (8 minutos) y respaldo energético mediante UPS.

---

## Arquitectura de la Solución

El sistema implementa una **arquitectura en capas  con API RESTful**, elegida para garantizar un control centralizado de seguridad y un mantenimiento ágil.

```text
+-----------------------------------------------------------------------+
|  1. CAPA DE PRESENTACIÓN (Frontend)                                   |
|     HTML5 / CSS3 / JavaScript · Portales por Rol · Comunicación HTTPS |
+-----------------------------------+-----------------------------------+
                                    | Peticiones REST (JSON) + CSRF
                                    v
+-----------------------------------------------------------------------+
|  2. CAPA DE LÓGICA DE NEGOCIO (Backend - Django 5.2)                  |
|     - Enrutamiento (urls.py) y Controladores (views.py)               |
|     - Autenticación (RUT/Correo + OTP Brevo) y RBAC (@rol_requerido)  |
|     - Validación de integridad de archivos (Hash) y Audit Log         |
+-------------------+-----------------------------------+---------------+
                    |                                   |
                    v                                   v
+-----------------------------------+   +-------------------------------+
|  3. CAPA DE PERSISTENCIA          |   |  4. CAPA DE RESGUARDO         |
|     - PostgreSQL 18 (Datos        |   |     - Réplica en tiempo real  |
|       transaccionales en 3FN)     |   |     - Respaldos automáticos   |
|     - Almacenamiento Privado      |   |       en Microsoft Azure      |
|       (Archivos adjuntos)         |   |                               |
+-----------------------------------+   +-------------------------------+
---
