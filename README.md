# **LifeGuard B'UP**

Plataforma web segura para la gestión de fichas clínicas electrónicas, desarrollada por **SixVcompany** para el **Hospital Aquiles Miro** (Proyecto Capstone_004D).

---

## **Descripción del Proyecto**

### **¿Qué hace?**
LifeGuard B'UP permite digitalizar, administrar y auditar el ciclo de vida de las fichas clínicas electrónicas y sus documentos médicos adjuntos dentro de un entorno hospitalario.

### **¿A quién va dirigido?**
Está diseñado para cuatro perfiles operativos dentro de una institución de salud:
* **Médicos:** Creación y consulta de fichas clínicas y carga de exámenes/adjuntos.
* **Administrativos:** Gestión de registros de pacientes y operación administrativa.
* **Pacientes:** Consulta de su propio historial clínico y descarga segura de documentos.
* **Auditores:** Supervisión de trazabilidad mediante registros de actividad inalterables.

### **¿Qué problema resuelve?**
Aborda las deficiencias de seguridad, trazabilidad y rendimiento de los sistemas clínicos tradicionales:
* **Control de acceso estricto (RBAC):** Evita accesos no autorizados filtrando vistas y datos por rol en el servidor.
* **Trazabilidad inalterable:** Implementa un *audit log* de solo inserción que registra quién accede o modifica cada ficha, sin posibilidad de edición o borrado por ningún rol.
* **Optimización de base de datos:** Separa los archivos pesados de la base de datos relacional, almacenando únicamente su ruta y un *hash* de integridad (SHA-256) validado al subir y descargar.
* **Continuidad operativa:** Incorpora réplica en tiempo real y respaldos automatizados hacia un repositorio externo en la nube.

---

## **Tecnologías Utilizadas**

* **Lenguaje:** Python 3.11
* **Framework Backend:** Django 5.2 (API RESTful en JSON)
* **Frontend:** HTML5, CSS3, JavaScript (portales diferenciados por rol)
* **Base de Datos:** PostgreSQL 18 (administrada con pgAdmin 4)
* **Servicios Cloud y Externos:**
  * **Microsoft Azure:** Repositorio externo para respaldos automatizados y recuperación ante desastres.
  * **Brevo (SMTP/API):** Envío de códigos de verificación de un solo uso (OTP) por correo electrónico.
* **Seguridad e Infraestructura:** HTTPS, protección CSRF, contraseñas con hash PBKDF2-SHA256, validación de RUT (Módulo 11), cierre de sesión automático por inactividad (8 minutos) y respaldo energético mediante UPS.

---

## **Arquitectura de la Solución**

El sistema implementa una **arquitectura en capas (monolito modular) con API RESTful**, elegida para garantizar un control centralizado de seguridad y un mantenimiento ágil.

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
```

### **Flujo de una petición**
1. **El navegador realiza una solicitud sobre HTTPS.**
2. **`urls.py` enruta la petición hacia `views.py`.**
3. **El backend valida la sesión activa, el rol del usuario (`rol_requerido`) y la propiedad de los datos.**
4. **`models.py` ejecuta la transacción en PostgreSQL 18 y registra el evento en la tabla de auditoría.**

---

## **Instrucciones para Ejecutar el Proyecto Localmente**

### **Prerrequisitos**
* **Python 3.11 o superior**
* **PostgreSQL 18 (o PostgreSQL 15+)**
* **Git**

### **Pasos de instalación**

**Clonar el repositorio:**
```bash
git clone https://github.com/tu-usuario/lifeguard-bup.git
cd lifeguard-bup
```

**Crear y activar un entorno virtual:**

**En Linux / macOS**
```bash
python3.11 -m venv venv
source venv/bin/activate
```

**En Windows**
```bash
python -m venv venv
venv\Scripts\activate
```

**Instalar dependencias:**
```bash
pip install -r requirements.txt
```

**Configurar variables de entorno:**
Crea un archivo `.env` en la raíz del proyecto basado en la siguiente plantilla:

```env
DEBUG=True
SECRET_KEY=tu_clave_secreta_django
ALLOWED_HOSTS=localhost,127.0.0.1

# Base de datos PostgreSQL
DB_NAME=lifeguard_db
DB_USER=postgres
DB_PASSWORD=tu_password
DB_HOST=localhost
DB_PORT=5432

# Servicio de correo Brevo
BREVO_API_KEY=tu_api_key_brevo
DEFAULT_FROM_EMAIL=noreply@lifeguard.cl

# Almacenamiento y respaldos Azure
AZURE_STORAGE_CONNECTION_STRING=tu_connection_string_azure
AZURE_CONTAINER_NAME=respaldos-lifeguard
```

**Crear la base de datos y aplicar migraciones:**
```bash
python manage.py migrate
```

**Crear un superusuario inicial:**
```bash
python manage.py createsuperuser
```

**Levantar el servidor de desarrollo:**
```bash
python manage.py runserver
```

Accede a la aplicación en [http://127.0.0.1:8000/](http://127.0.0.1:8000/).

---

## **Metodología de Trabajo del Equipo**

El proyecto se desarrolló bajo una **metodología híbrida (Cascada + Scrum)** a lo largo de **14 semanas (01/09/2026 al 04/12/2026)**:

* **Fase Inicial en Cascada (3 semanas):** Levantamiento de requerimientos, diseño de arquitectura, modelado relacional de base de datos (3FN) y definición de controles de seguridad previos a la codificación.
* **Construcción Iterativa con Scrum (3 Sprints de 3 semanas):**
  * **Sprint 1:** Autenticación, gestión de usuarios y control de acceso por roles (RBAC).
  * **Sprint 2:** Gestión de fichas clínicas y carga/validación de archivos adjuntos.
  * **Sprint 3:** Módulo de auditoría inalterable y automatización de respaldos en Azure.
* **Prácticas Ágiles:** Sprint Planning, Daily Scrums (15 min), seguimiento mediante Scrumboard y Burndown Chart, gestión de bloqueos con Impediment Log, Sprint Review con validación de incrementos y Sprint Retrospective.
* **Fase de Cierre:** Pruebas de integración, validación de recuperación ante desastres y entrega final.

---

## **Integrantes del Equipo (SixVcompany)**

| **Integrante** | **Rol Principal** | **Responsabilidades Clave** |
| :--- | :--- | :--- |
| **Amaro Astorga** | **Gerente de Proyecto y Product Owner** | Priorización del backlog, gestión de alcance, presupuesto, carta Gantt, documentación técnica y apoyo en backend. |
| **Virginia Silva** | **Scrum Master y Encargada de Base de Datos** | Facilitación de ceremonias Scrum, eliminación de impedimentos, modelado relacional en PostgreSQL y desarrollo web en Django. |
| **Benjamín Veliz** | **Desarrollador Backend y API RESTful** | Implementación de lógica de negocio, sistema de autenticación, controles de seguridad RBAC y gestión de fichas clínicas. |