# LVTransport — estado verificable de implementación

Actualizado: 2026-11-15. Decisiones: ../LVTRANSPORT_DECISIONS.md.
Implementación local autorizada de plataforma funcional. Sin merge. Despliegue VPS autorizado, realizado y verificado: ver VPS_DEPLOYMENT_2026_11_16.md.
La plataforma completa todavía no está terminada ni validada en producción.

## Continuidad del historial

Consultar el [inventario de commits, PR y pendientes de staging](continuidad-historica-2026-11-20/README.md) antes de recuperar o sustituir funciones históricas.

## Recorrido implementado

Reserva pública → JSON existente → intake operacional con identidad conservada.
Admin autenticado → vehículo registrado (propio/externo) → conductor autorizado y
presencia reciente → asignación persistida en la misma reserva → conductor asignado
acepta/inicia/completa mediante transiciones canónicas → tracking del mismo registro.
No se inventan Trip IDs: la ejecución física usa por ahora el lifecycle existente.

Asignaciones, versiones, recibos idempotentes y transiciones de auditoría sobreviven
reinicios. Las escrituras usan fichero temporal, fsync, rename y lectura de comprobación.
La consistencia de comandos requiere UN proceso escritor Node: esto no ofrece bloqueo
multiproceso ni una transacción distribuida. No desplegar varios escritores sobre ese JSON.
El Map histórico conserva la función de intake compatible; no es autoridad del nuevo
flujo persistido. No se sobrescriben proyecciones históricas avanzadas al leer intake.

## Identidad y superficies reales

Firebase SDK oficial → sesión verificada en backend; cada comando vuelve a verificar
identidad/estado/alcance. La cuenta admin autorizada anteriormente sigue documentada;
no se aplicaron nuevos grants. Los conductores deben existir con role=driver y
status=active en Firebase; no hay conductores sembrados ni botones para autoasignar roles.

Cliente: acceso Google de alcance propio, reservas vinculadas al UID verificado,
consulta y cancelación de reservas propias pendientes. Una cuenta Firebase sin claims
puede identificarse como cliente solo mediante el verificador explícito de ese alcance;
esto no escribe claims ni abre Operations. No se reclaman reservas anónimas por email.
El formulario conserva el envío anónimo existente cuando no hay sesión de cliente.

Admin: reservas persistidas, alta de vehículos propios/externos, disponibilidad real,
asignación y cancelación. Driver: vehículo, disponibilidad, heartbeat separado de la
intención, reservas asignadas y acciones válidas del lifecycle. Refresco y errores sin
éxitos optimistas. Las pantallas reutilizadas se montan también desde la web pública.

Ubicación: opt-in del conductor asignado con permiso del navegador; sesiones de envío
invalidan muestras/stop atrasados de sesiones anteriores. Solo admin y cliente dueño
ven coordenadas recientes. Tracking anónimo no expone GPS. Observaciones efímeras,
expiran en dos minutos, no se guardan en el JSON y no equivalen a posición físicamente
verificada. El fin del viaje detiene el acceso a su posición. No se inventan ETAs.

MoniRide: ayuda discreta, enlaces y consulta al tracking real; no afirma conexión con
un modelo IA, motor de pagos ni MONI Core. Founder conserva una frontera explícita:
admin no recibe autoridad Founder/Finance. Falta conectar su superficie real.

## Patrones BBox aplicados

Identidad estable, relaciones explícitas conductor/vehículo/reserva, estado deseado
separado de presencia observada, timestamps/frescura, autorización backend,
idempotencia, auditoría y lectura posterior a escritura. Sin XMO, firmware copiado,
subjects NATS nuevos, otro control plane ni microservicios adicionales.

## Verificación

11 pruebas HTTP operativas: recorrido completo con disco temporal y reinicio,
permisos/versión/transiciones, revocación, concurrencia y doble asignación,
heartbeat atrasado, propiedad cliente, cancelación idempotente, health y GPS consentido.
5 pruebas HTTP de intake: deduplicación, fallo de proyección/escritura y recuperación.
9 auth-boundary, 4 SDK Firebase, 4 panel-entry, 6 cliente operacional,
2 cliente de tracking MoniRide, 2 sesión HTTP y 1 launcher; 22 simulaciones Python.
Total comprobado: 66 pruebas correctas, sin fallos en las suites enumeradas.
Datos e identidades sintéticos se limitan a tests, sin insertar registros de producción.
Typecheck de las apps y builds web/admin/driver/business y API correctos en copia
temporal; git diff --check correcto. No se generan mirrors en el repo.
Estas pruebas no sustituyen Google Login real en navegador ni aceptación en producción.

## Pendientes concretos

- Verificar Google Login en navegador con cuentas/vehículos autorizados.
- Firebase: lvtransport.be y www.lvtransport.be añadidos con autorización explícita
  y lectura posterior correcta; ver FIREBASE_AUTHORIZED_DOMAINS.md. Login real
  en navegador sigue pendiente.
- Dispatch automático, expiración/reasignación automática y recuperación operacional
  offline no están demostrados por este flujo; no trasladar garantías del Map antiguo.
- Finance/pagos/facturas/liquidaciones: proveedor y comisiones/límites definitivos
  pendientes. Las tarifas públicas existentes se preservan. No hubo movimientos reales.
- Founder OS y conexión de MONI Assistant de proyecto requieren integración real,
  manteniendo separación de autoridad y posibilidad de venta independiente.
- Observabilidad/readiness de proveedores: UNKNOWN cuando no se ha comprobado;
  liveness HTTP no certifica Firebase, pagos ni infraestructura.
- Despliegue VPS inicial realizado con autorización específica posterior: Nginx/PM2,
  HTTPS y firewall configurados; DNS conservado. Merge no realizado. Ver informe de despliegue.

## Archivos de esta fase y justificación de alcance

El alcance es la plataforma completa, no una modificación visual de homepage.
Se preservan cambios previos/concurrentes; package.json/lock y otros archivos de auth
ya modificados previamente no se reinterpretan como cambios de esta fase.

| Archivo | Motivo |
| --- | --- |
| AGENTS.md | Referencia persistente a decisiones y trabajo vigente |
| docs/LVTRANSPORT_DECISIONS.md | Requisitos confirmados, autoridad y límites |
| docs/architecture/LVTRANSPORT_IMPLEMENTATION_STATUS.md | Estado, evidencia y pendientes |
| apps/api/src/modules/bookings/service.ts | Intake tras persistencia y alcance de identidad |
| apps/api/src/modules/bookings/operational-projection.ts | Compatibilidad sin sobrescribir operación avanzada |
| apps/api/src/modules/bookings/repository.ts | Escritura verificable y operaciones sobre almacén existente |
| apps/api/src/modules/bookings/dto.ts | Identidad verificada interna y relación de asignación |
| apps/api/src/modules/bookings/fingerprint.ts | Separar dedupe público de identidad verificada |
| apps/api/src/modules/bookings/operations.ts | Comandos, permisos, idempotencia, presencia y GPS |
| apps/api/src/routes/v1/customer-booking.routes.ts | Factory de servicio y contrato público conservado |
| apps/api/src/routes/v1/booking-operations.routes.ts | API autenticada de operaciones |
| apps/api/src/routes/v1/customer-account.routes.ts | Recursos propios del cliente verificado |
| apps/api/src/routes/v1/auth-session.routes.ts | Sesión de cliente de alcance explícito |
| apps/api/src/routes/v1/index.ts | Montaje con instancia operacional compartida |
| apps/api/src/auth/services/firebase-admin-bootstrap.ts | Verificador cliente y directorio real driver, sin grants |
| apps/api/src/auth/services/firebase-identity-verifier.ts | Alcance cliente opcional en verificador confiable |
| apps/api/src/controllers/health.controller.ts | Respuestas HTTP y readiness honesto |
| packages/auth/src/services/operations-client.ts | Peticiones verificadas y cierre de presencia/GPS |
| packages/auth/src/index.ts | Exportar cliente y tipos reutilizables |
| packages/auth/src/providers/firebase-auth.provider.ts | Admitir superficie cliente sin otorgar roles |
| apps/admin/src/app/VerifiedPortal.tsx | Montaje autenticado de operación persistida |
| apps/admin/src/app/BookingOperations.tsx | Gestión real de reservas/flota/asignación |
| apps/admin/src/modules/auth/components/GoogleLoginBoundary.tsx | Verificación backend antes de abrir pantalla |
| apps/driver/src/app/VerifiedPortal.tsx | Montaje autenticado de operación driver |
| apps/driver/src/app/DriverOperations.tsx | Disponibilidad, viaje y consentimiento GPS |
| apps/driver/src/modules/auth/components/GoogleLoginBoundary.tsx | Sesión verificada compartiendo contrato |
| apps/web/src/pages/OperationsAccess.tsx | Reutilizar portales; frontera Founder explícita |
| apps/web/src/pages/PublicBooking.tsx | Reserva real y reintentos idempotentes sin mirrors obsoletos |
| apps/web/src/pages/CustomerAccount.tsx | Recursos y seguimiento del propio cliente |
| apps/web/src/pages/PublicHome.tsx | Conservar Hero y ayuda MoniRide discreta |
| apps/web/src/modules/moni/components/LiveMoniAssistant.tsx | Ayuda/tracking con datos reales |
| apps/web/src/modules/moni/components/MoniAssistant.tsx | Reexportar implementación real |
| apps/web/src/modules/moni/services/booking-status-client.ts | Validar respuesta/ref sin inventar estados |
| apps/web/src/main.tsx | Montaje y carga diferida de superficies existentes |
| apps/web/tailwind.config.ts | Incluir estilos de las cuatro pantallas reutilizadas |
| tests/booking-operations-http.test.mjs | Intake real con persistencia temporal |
| tests/operational-platform-http.test.mjs | E2E HTTP, permisos, concurrencia y GPS |
| tests/auth-boundary.test.mjs | Aislamiento del alcance cliente |
| tests/auth-session-http.test.mjs | Sesión cliente no abre sesión operacional |
| tests/operations-client.test.mjs | Cliente verificado, errores y permisos |
| tests/public-booking-client.test.mjs | Tracking MoniRide sin inferencias falsas |

No se reemplaza API productiva por mock, localStorage ni demo. No se cambian tarifas,
rutas públicas, lifecycle canónico, Hero, configuración de despliegue ni mirrors JS.

### Continuidad: cierre de sesión (2026-11-15)

Corregido en packages/auth/src/services/operations-client.ts: el fallo al detener
el GPS ya no impide intentar retirar disponibilidad antes de cerrar la sesión.
Regresión añadida en tests/operations-client.test.mjs; seis pruebas del cliente
correctas. Son los dos archivos de código/pruebas modificados en este seguimiento;
este informe registra el resultado. No cambian endpoints, lifecycle, permisos reales,
producción, dependencias ni mocks de producción.

### Autorización de publicación

Leonardo autorizó desplegar en la VPS ubuntu@51.222.107.59. Primera conexión SSH
rechazada porque su clave ED25519 no figura en known_hosts. No se desactivó la
verificación de host ni se modificó la VPS. Pendiente verificar identidad SSH.

### VPS publicada (16-11-2026)

SSH validado y publicación completada; la falta de acceso registrada anteriormente
quedó resuelta mediante la clave pública instalada por Leonardo. HTTPS/archivos/API
y lectura Firebase desde VPS verificados. Ver VPS_DEPLOYMENT_2026_11_16.md.

### Base visual seleccionada publicada — 16-11-2026

Leonardo eligió Calm Luxury Mobility como base incompleta. HeroSection.tsx ahora
usa su identidad visual y consulta tracking real; mantiene tarifas/servicios y
enlaza reservas/portales existentes. Cuatro accesos MONI según #409, sin nuevos
permisos. Ver CALM_LUXURY_HOME_2026_11_16.md (archivos, checks y respaldo).
#128 se mantiene exclusivamente como análisis; no se implementó chat/voz/gobernanza.

### Entrega verificada — revocación HTTP 401 (18-11-2026)

Solicitud de Leonardo: coordinar modelos locales y registrar en GitHub cada avance
verificado. Este registro distingue la entrega del trabajo previo aún sin commit.

- `packages/auth/src/services/operations-client.ts`: invalidar el cliente y ejecutar
  cierre de sesión antes de interpretar el cuerpo de una respuesta HTTP 401.
  Un callback de presentación que falla tampoco evita intentar signOut.
- `tests/operations-client.test.mjs`: regresiones para 401 con HTML, cuerpo vacío,
  JSON inválido y callback que falla; las siguientes solicitudes quedan bloqueadas.
- Este documento: evidencia y límites de la entrega.

Reproducción: la prueba de cuerpos no JSON falló antes del arreglo (callback no
invocado). Tras el arreglo, 8 pruebas del cliente, 9 de auth-boundary y 2 de tracking
pasan (19 en total). Typecheck de web/admin/driver correcto. Builds Vite de esas
3 apps correctos con salida en /tmp, sin generar bundles/mirrors en el repositorio.
`git diff --check` correcto. Validación sobre el workspace completo existente;
no equivale a certificar un checkout limpio de esta entrega aislada.

Orquestación ejecutada: Qwen3:8b (93,84 s) y Gemma4:12b (73,02 s), por turnos en
Minisforum, revisaron el código anterior con una pregunta dirigida sobre 401 no JSON.
Ambos describieron el fallo; no son descubrimientos independientes ni pruebas de
corrección. Qwen propuso un test incompatible con este contrato y no se copió.
Los tests ejecutables y el parche fueron revisados por Codex.

VPS: leonidas-ollama.service activo; modelo qwen3:1.7b confirmado por /api/tags.
Se encargó revisión independiente por /api/chat: completó 220 tokens sin texto en
message.content; no se acepta como revisión útil ni como cambio realizado.
No se editó código ni configuración de producción en la VPS.

Artefactos de ejecución temporales: /tmp/lvtp-local-reviews-20261118/ y
/tmp/lvtp-vps-review-20261118.txt (no persistentes ni necesarios para usar el arreglo).
No hubo nuevos permisos de usuario, cambios de endpoints/lifecycle/dependencias,
mock de API, merge o despliegue. Esta entrega no termina la plataforma completa.

### Entrega publicada — validación de reservas (19-11-2026)

Autorización posterior de Leonardo: desplegar entregas con pruebas positivas y
registrar cada avance en GitHub; ver LVTRANSPORT_DECISIONS.md. Sin merge automático.

MONI devolvió trabajos aislados de ingeniería completados de Codex y Devstral,
ambos sobre validation.ts. Se revisó la propuesta de Devstral (tarea
0f26cbb49d34c3c671fb4affb01c11cb), adaptando comprobaciones null para conservar los
errores de campos ausentes. Cuatro guardas rechazan payload array y pickup,
destination o fecha con tipos incorrectos antes de trim/Date. Se conserva el alias
scheduledAt, la precedencia de scheduleAt, normalización y reglas existentes.

Pruebas propias: antes, 3 de 4 regresiones fallaban; después pasan 4 de validación,
8 de cliente operacional y 16 HTTP de reservas/operación (28 en total). Typecheck
API, bundle esbuild y diff --check correctos. Qwen3:1.7b revisó cobertura desde la
VPS, pero su respuesta confundía casos válidos: descartada como evidencia de
aceptación. No se aplicaron sus sugerencias. Esto demuestra consumo de un parche
acotado de MONI/Devstral, no autonomía general ni ejecución sin supervisión.

Despliegue 2026-11-19 06:31:54 UTC: baseline reconstruida idéntica byte por byte a
la API activa (SHA256 3db485aa…); candidate solo añade las cuatro comprobaciones
(SHA256 ffd82bdb…). Backup: /home/ubuntu/lvtp-backups/booking-validation-20261119T063154Z.
Sustitución atómica de server.cjs y reinicio de lvtransport-api con su configuración
existente. /health volvió a 200; tres endpoints privados mantienen 401; dos
solicitudes deliberadamente inválidas rechazadas con 400 antes de crear reservas.
No se escribieron datos de reservas ni se cambiaron Nginx, DNS, SSL, puertos,
variables, dependencias o permisos. La web permanece intacta.

La corrección de sesiones del 18-11 sigue pendiente de despliegue web: los assets
publicados difieren de la copia local y no se sobrescribieron cambios ajenos.
Evidencia persistente y hashes: verification/LVTP_BOOKING_VALIDATION_20261119.json.

Archivos de esta entrega y motivo:
- apps/api/src/modules/bookings/validation.ts: cuatro comprobaciones de tipos.
- tests/booking-validation.test.mjs: regresiones y compatibilidad del contrato.
- docs/LVTRANSPORT_DECISIONS.md: autorización posterior de entregas a VPS/GitHub.
- docs/architecture/LVTRANSPORT_IMPLEMENTATION_STATUS.md: resultado y pendientes.
- verification/LVTP_BOOKING_VALIDATION_20261119.json: recibos, hashes y verificación.

API autorizada por el alcance funcional; no se tocaron archivos prohibidos fuera
del alcance. No se reemplazó API por mocks, demo ni almacenamiento del navegador.

### Sesiones publicadas conservando la web — 19-11-2026

La corrección 401 del 18-11 ya está desplegada. La web activa no correspondía al
build del workspace; para preservar sus cambios se preparó un paquete acotado:
compilación de operations-client.ts, sustitución de su clase mediante AST en el
módulo publicado y nuevos nombres/referencias para los cuatro JS alcanzables.
Las cuatro entradas HTML solo cambian la referencia del script. CSS, textos,
rutas, componentes de presentación y assets anteriores permanecen intactos.
No se editaron mirrors generados del repositorio ni se publicó el build local completo.

Herramienta reproducible de preparación (solo escribe un directorio nuevo /tmp):
`node tools/release/prepare-session-patch.mjs SNAPSHOT_PUBLICO /tmp/SALIDA_NUEVA`
Requiere snapshot completo de la web; rechaza enlaces simbólicos, una salida
existente y una clase de cliente con una interfaz inesperada. El manifiesto
registra hashes anteriores/nuevos y fuente. No realiza red, despliegue ni reinicios.
Para comprobar la clase compilada:
`node tests/operations-client.test.mjs --artifact=/tmp/SALIDA_NUEVA/deployed-client.cjs`
El fichero de prueba aislado no se publica en la web.

Verificación: 8 pruebas sobre fuente y las mismas 8 sobre cliente compilado,
parse de los cuatro módulos nuevos y typecheck web/admin/driver correctos.
Firefox headless comparó el texto de /, /booking/, /admin/, /driver/ y /founder
con el snapshot publicado; coincidió antes y después del despliegue. El navegador
importó además el módulo servido por HTTPS y comprobó un 401 HTML con fetch
sintético local al test: callback y signOut una vez, petición posterior bloqueada.
Esto no creó reservas ni verificó Google Login con una cuenta real.
Una primera prueba navegaba antes de acabar los imports diferidos y cancelaba una
descarga; se corrigió la espera del harness, y la repetición pasó sin errores JS.

Publicado 2026-11-19 07:07:15 UTC con comprobación previa de hashes, assets antes que
HTML, reemplazos atómicos, respaldo completo y rollback de entradas disponible.
Backup: /home/ubuntu/lvtp-backups/session-web-20261119T070715Z.
Ocho archivos comprobados byte a byte por HTTPS; cinco rutas y www correctos;
health API 200 y endpoints privados 401. CSS y API sin modificaciones, sin cambio
Nginx/PM2/DNS/SSL/puertos/variables/dependencias ni datos operacionales.
Evidencia: verification/LVTP_SESSION_RELEASE_20261119.json.

Archivos de esta entrega:
- tools/release/prepare-session-patch.mjs: preparar paquete mínimo desde fuente y snapshot.
- tests/operations-client.test.mjs: ejecutar las mismas regresiones contra el artefacto compilado.
- verification/LVTP_SESSION_RELEASE_20261119.json: manifiesto y recibos de pruebas/publicación.
- docs/architecture/LVTRANSPORT_IMPLEMENTATION_STATUS.md: registrar resultado y aceptación pendiente.

No hubo cambios de producto fuera del alcance autorizado ni API sustituida por demo.
La aceptación Google real y el viaje completo con recursos autorizados siguen pendientes.

### Verificación tras el reinicio — 19-11-2026

Las entregas de reservas y sesiones constan en el PR #410, abierto. Los ocho
archivos de la corrección de sesiones servidos por HTTPS coinciden con los
SHA-256 del manifiesto. La API en api.lvtransport.be responde 200 JSON en
`/health` y 401 JSON a las lecturas anónimas de sesión, reservas operativas y
reservas de cliente. La portada y las rutas de reserva, Admin, Driver y Founder
responden 200 en el dominio público.

En el workspace actual pasan 53 pruebas Node y 22 de simulación Python.
También pasan el typecheck de las apps y los builds de web, admin, driver y
business con salida temporal. Este seguimiento actualiza solo este registro.

Para la aceptación en producción falta iniciar sesión en navegador con
Google y confirmar un conductor activo y un vehículo autorizado para la
prueba. El recorrido debe vincular una sola referencia desde la reserva del
cliente y la asignación de Admin hasta la aceptación, inicio y finalización
por el conductor, y comprobar los estados visibles en tracking. En esta
verificación se hicieron únicamente lecturas públicas y anónimas de producción.

### Corrección de acceso en Firefox — 19-11-2026

Firefox reprodujo un TypeError al utilizar la instancia del cliente como receptor
de fetch, antes de contactar a la API. Con fetch invocado como función, Firefox
headless recibió y aceptó una sesión Admin de un servidor de prueba local.
Las nueve pruebas del cliente pasan sobre la fuente y el artefacto compilado.
El typecheck de las apps pasa.

Publicado con respaldo en
`/home/ubuntu/lvtp-backups/browser-fetch-20261119T161743Z`. Los ocho archivos
verificados por HTTPS conservan el grafo de la web publicada. La API y Firebase
mantienen sus permisos. Falta confirmar el inicio con Google con la cuenta real,
seguido de una reserva y viaje usando un conductor y un vehículo autorizados.

- `packages/auth/src/services/operations-client.ts` corrige la llamada nativa.
- `tests/operations-client.test.mjs` comprueba el receptor y una sesión Admin.
- `tools/release/prepare-session-patch.mjs` reconoce el cliente ya publicado.
- Este registro documenta reproducción, verificación y respaldo.

Los dos componentes `GoogleLoginBoundary.tsx` de Admin y Driver contienen
diagnóstico adicional en el workspace local. Pasaron sus pruebas de entrada,
typecheck y builds Web/Admin/Driver. El parche en producción incluye únicamente
la corrección de fetch.

### Aceptación registrada y trabajo paralelo — 19-11-2026

El issue [#411](https://github.com/LVTP2004/lvtransport-platform/issues/411)
mantiene pendiente la aceptación con Google y un viaje de extremo a extremo
con recursos autorizados. Las pruebas locales usan identidades sintéticas.

- `apps/api/src/modules/bookings/operations.ts` elimina las observaciones y la
  sesión de GPS solo después de confirmar la escritura de la transición terminal.
- `tests/operational-platform-http.test.mjs` reproduce la pérdida de GPS tras un
  fallo antes del commit y comprueba que un reintento confirmado sí cierra el GPS.
- `apps/web/src/pages/PublicBooking.tsx` reutiliza el cliente de tracking que
  valida referencia y estado y descarta respuestas de consultas sustituidas.
- Este registro documenta los cambios y enlaza la aceptación pendiente.

Pasan 55 pruebas Node, 22 simulaciones Python, typecheck, build Web, bundle API
y `git diff --check`. Las dos correcciones quedan locales. La rama del PR #410
no contiene la base completa de esos módulos. Para publicar código de forma
reproducible queda consolidar la base, conservando los cambios existentes.

### Reanudación de la revisión tras el reinicio — 19-11-2026

Volvieron a pasar las 12 pruebas HTTP de la plataforma operativa, incluido el
fallo de escritura terminal con GPS activo, el typecheck y el build web con
salida temporal. Al consultar el árbol del PR #410 en `4b3216ea`, se confirmó
que siguen faltando `apps/api/src/modules/bookings/operations.ts`,
`apps/api/src/routes/v1/booking-operations.routes.ts`,
`apps/web/src/pages/PublicBooking.tsx` y `tests/operational-platform-http.test.mjs`.
El PR ya tiene los archivos de entrada `apps/web/src/main.tsx` y
`packages/auth/src/index.ts`, que deben compararse con sus versiones locales al
consolidar la base. La aceptación con identidades y recursos reales continúa en
el issue #411.

`qwen3-coder:30b` no pudo iniciar en Ollama por falta de memoria en la GPU.
La revisión directa comprobó que la limpieza de GPS se ejecuta después de
`repository.transact`, y la prueba HTTP confirmó que un fallo antes de guardar
preserva la sesión hasta el reintento exitoso.

### GPS y seguimiento publicados en la VPS — 19-11-2026

Entrega `gps-tracking-20261119T194949Z`. Se aplicaron parches acotados sobre
los artefactos activos para preservar las correcciones de producción. El bundle
de API difiere únicamente en la limpieza de GPS después de confirmar la
transacción. La web conserva su grafo de módulos y usa el cliente de seguimiento
existente para validar la referencia y el estado y descartar respuestas antiguas.
Se añadieron cuatro JS versionados y se actualizaron las referencias del script
en `index.html`, `booking/index.html`, `admin/index.html` y `driver/index.html`.

Pasaron 55 pruebas locales de Node, typecheck y build web. Sobre el bundle de
API candidato pasaron las 12 pruebas HTTP; la regresión de GPS falló como se
esperaba sobre el bundle anterior. Pasaron cuatro pruebas sobre el artefacto web
y una en Firefox. La comprobación previa al reinicio encontró cero reservas
asignadas activas. Se reinició `lvtransport-api` con su configuración existente.

Tras publicar, los ocho archivos web coincidieron por SHA-256 con las
respuestas HTTPS. Founder y tracking respondieron 200. La salud de la API
respondió 200 JSON, las tres rutas privadas 401 JSON y una referencia de
seguimiento inexistente 404 JSON. SHA-256 de la API activa:
`32b706018d3d479cc97fcffeded253646811763249b49dc8bb0817704fbeb6ed`.
Respaldo y manifiesto: `/home/ubuntu/lvtp-backups/gps-tracking-20261119T194949Z`.
Se conservaron los assets anteriores, los datos, el acceso real a la API y la
configuración de la VPS. La aceptación con Google y un viaje autorizado sigue
en el issue #411.

Las fuentes quedaron consolidadas en el PR #410, commit `c510828`. En una copia
limpia pasaron la instalación con lockfile congelado, 34 pruebas, el typecheck y
los builds de API, Web, Admin, Driver y Business. La lista de archivos e
integración está en el commit. Este paso no volvió a publicar en la VPS.

### Acceso sin contraseña con sesión recordada — 20-11-2026

Ride, Driver, Control Tower y Founder OS usan un formulario compartido con
enlace de correo y Google. El botón principal informa del envío y el formulario
confirma si el enlace se ha enviado. La sesión en el navegador es opcional y
se selecciona en el dispositivo donde se completa el acceso. Al volver al
portal, la web verifica otra vez el usuario y sus permisos con la API.
Cerrar sesión elimina la sesión guardada.

Founder OS guarda su sesión por separado de Control Tower en Firebase. El
backend conserva el permiso operativo de Admin que se usaba anteriormente
para Founder. Los correos del registro de decisiones se mantienen como
asignaciones previstas, pendientes de activación y verificación en producción.

Pasaron 12 pruebas de sesión y autorización, y el typecheck y la compilación
de Web, Admin y Driver. En Firefox a 420 px se verificaron los formularios
iniciales y de confirmación de los cuatro portales. La comprobación de navegador
no envió correos ni inició sesiones reales.

Publicado en la VPS el 20-11-2026 a las 08:30 UTC. Se añadieron cuatro módulos
JS versionados y solo se cambió la referencia al módulo principal en
`index.html`, `booking/index.html`, `admin/index.html` y `driver/index.html`.
El módulo público principal coincide byte por byte al normalizar las referencias
a los módulos de acceso. Los dos archivos CSS se conservan. Se verificaron por
HTTPS los hashes de las cuatro entradas, cuatro módulos y dos CSS. En Firefox
se comprobaron los cuatro formularios iniciales y las cuatro pantallas de
confirmación sin enviar correos. Queda por validar el acceso con las cuentas
reales. Respaldo: `/home/ubuntu/lvtp-backups/login-ux-20261120T083000Z`.

En local, «Mis reservas» sugiere el correo ya escrito en el formulario de
reserva. Una edición manual tiene prioridad, incluso si se borra el campo.
La sugerencia dura lo que dura la página. Firefox verificó el prellenado y la
edición sin enviar datos. Pasaron el typecheck de Web, Admin y Driver y el
build de Web. Publicado a las 09:41 UTC del 20-11-2026. El formulario
distingue la cuota agotada de un bloqueo temporal por demasiados intentos.
Firefox verificó el prellenado en producción sin enviar reservas ni correos.
Coincidieron los hashes HTTPS de los cuatro HTML, cuatro módulos y dos CSS.
Respaldo: `/home/ubuntu/lvtp-backups/email-prefill-20261120T094121Z`.

### Separación de Founder OS y Control Tower

La API local exige el rol `founder` activo y el correo verificado para conceder
`founder:read`. Founder puede consultar reservas, vehículos y conductores.
La vista de Founder omite datos de contacto y notas de reserva. Las escrituras
operativas conservan sus controles actuales y el panel Founder verifica el
permiso nuevo mediante la API antes de mostrar datos.

Pasaron 36 pruebas de autorización y operaciones, incluido el recorrido de
una reserva en un entorno aislado. Pasaron el typecheck de API, Web, Admin y
Driver y los builds aislados de API y Web. La separación sigue local. En
Firebase, el correo de Tower ya está verificado y le falta el rol. Driver ya
tiene el rol activo. Ride y Founder requieren una primera verificación.

### Alternativas de inicio de sesión

Ride y Driver tienen una integración local con Microsoft que utiliza la
verificación de sesión de la API y permite vincular Microsoft a un usuario
Firebase existente. El proveedor está deshabilitado en la interfaz hasta
configurar Microsoft en Firebase. Pasaron 13 pruebas de cliente, el typecheck
de Web, Admin y Driver y el build web con las dos configuraciones.

La revisión de producción confirmó que Firebase todavía no tiene configurado
el proveedor Microsoft y que la API no tiene un remitente de correo
transaccional configurado. El acceso por código para Tower y Founder está
pendiente de un servicio de entrega. No se modificaron cuentas ni permisos.

### Pagos en staging privado

Ride muestra el estado de la testbetaling por reserva verificada y el recibo
de simulación tras la captura. El servicio de staging usa una tarifa
confirmada de prueba de 42,50 EUR y una operación de reconciliación reservada
al administrador de pruebas. En la VPS, la prueba de integración verificó la
autorización, la captura después de finalizar, el mismo recibo al repetir,
la liberación al cancelar y la denegación de acceso para otros roles.

Pasaron tres pruebas del módulo de pagos, los typechecks de Web y API y el
build Web. El servicio de staging se reinició para publicar el cambio.
Producción y el emulador de identidad siguieron operativos. La integración
con un proveedor real, la tarifa operativa y la conciliación automática
siguen pendientes.

### Recuperación automática de pagos en staging privado

Al confirmar la tarifa de prueba con el rol de operaciones se registra una
autorización persistente. La tarea de recuperación consulta las autorizaciones
pendientes al iniciar y periódicamente. Captura tras completar el viaje y
libera tras cancelar o fallar. La automatización permanece activa en staging.

En la VPS se pausó la tarea, se finalizó la reserva de prueba 04928 y se
canceló otra. Ambas conservaron sus autorizaciones hasta reiniciar el
servicio privado. Al reiniciar, se recuperaron la captura y la liberación.
Las comprobaciones posteriores devolvieron el mismo recibo y ninguna emisión
para la cancelación. Pasaron las tres pruebas del servicio, el typecheck de
API y la compilación del bundle privado. Producción queda fuera del alcance.

### Reanudación tras el reinicio del 21-11-2026

Se verificó el árbol local existente con 63 pruebas Node, incluidas las
pruebas HTTP por loopback, el typecheck de las aplicaciones y el build de
Web con salida temporal. Se actualizaron las pruebas de entrada de Admin,
Driver y Founder para proporcionar la URL del navegador y verificar la
pantalla de acceso vigente. La prueba del popup de Google ahora proporciona
los exports que usa el adaptador actual de Firebase.

La copia local temporal del staging privado ya no existe. La consulta de
solo lectura a la VPS encontró el bundle `server-payments-auto.cjs` en
`/home/ubuntu/lvtp-staging/lvtransport-preview-d3638b86bce3`. Pasó
`node --check`. El archivo inicial de staging conserva fuentes de acceso
por código, pero su índice no incluye las fuentes de pagos. La comprobación
de procesos no confirmó que el worker del bundle estuviera activo. Quedan
pendientes la recuperación de las fuentes de pagos y la verificación
funcional del servicio privado. La consulta no leyó datos de pagos ni
reinició servicios.

### Fuentes de pagos recuperadas y comprobación del staging privado

Se recuperaron del historial el servicio de pagos simulados, su ruta de
lectura autenticada y las tres pruebas. El repositorio de staging conserva
la enumeración que utiliza el worker para retomar autorizaciones pendientes.
Las pruebas abren de nuevo el archivo y verifican que una captura o una
liberación elimina la autorización de la lista de recuperación. Pasaron las
tres pruebas y el typecheck de API. La ruta recuperada se mantiene sin montar.

El PID del servicio privado ejecuta `server-tower-reassignment.cjs`, una
versión posterior a `server-payments-auto.cjs`. Su endpoint local de salud
respondió con emulador de Firebase, pagos simulados y
`paymentRecovery: true`. Esta comprobación fue de solo lectura y no
ejecutó una nueva conciliación. Queda por repetir la prueba integral sobre
el bundle actual con reservas de prueba y recuperar el punto de entrada
completo de staging.

### Conciliación automática verificada en el staging activo

La prueba integral se ejecutó contra el bundle activo de Control Tower en
staging privado. Antes de crear reservas, verificó el emulador de identidad,
el buzón de pruebas, el modo de pagos simulados, la recuperación habilitada y
el permiso vigente del conductor de pruebas. Control Tower confirmó una
tarifa simulada de 42,50 EUR para cada reserva.

- La reserva de prueba 38407 recorrió asignación, aceptación, recogida y
  finalización. El worker capturó el importe automáticamente. El recibo se
  conservó al consultarlo de nuevo después de otros ciclos del worker.
- La reserva de prueba 44281 se canceló después de autorizar el importe.
  El worker liberó la autorización automáticamente y no emitió recibo.
- El cliente no pudo confirmar tarifas y Control Tower no pudo consultar el
  pago por la ruta reservada al pasajero. El seguimiento público reflejó la
  finalización y Founder pudo consultar el estado sin datos de contacto.

La prueba se ejecutó con identidades, vehículo y reservas de staging. No
reinició el servicio, desplegó código ni realizó cargos reales. La
recuperación del punto de entrada completo de staging sigue pendiente.

### Punto de entrada de staging recuperado

`tools/release/staging-entry-recovery.patch` conserva el punto de entrada
`preview-vps/entry.ts` y los ajustes de API necesarios para compilarlo.
El parche se comprobó sobre una copia aislada de `apps/api/src` que incluye
las fuentes de pagos simulados recuperadas anteriormente. La copia pasó
el typecheck de API, el build de esbuild para Node 22 y `node --check`.

La sección compilada desde `var projectId` hasta el final coincide con
la del bundle activo `server-tower-reassignment.cjs` de staging. SHA-256:
`41446720fe0db9b8cc81c4d7c9edb079d4d52ad9a1792934fd28aec10e916b8e`.
La coincidencia cubre el punto de entrada compilado. Los módulos que lo
preceden en el bundle no se compararon byte por byte. El modo Stripe de
prueba aparece en las fuentes recuperadas. La entrega activa se verificó
con pagos simulados.

El parche debe aplicarse a una copia aislada con `git apply`. Para compilar,
usar el esbuild instalado con Vite, `preview-vps/entry.ts` como entrada,
`bundle: true`, plataforma Node, formato CJS, destino Node 22 y
`firebase-admin/app`, `firebase-admin/auth` y `express` como externos.
No se ejecutó el nuevo bundle ni se modificó el servicio privado.

### Prueba integral del bundle reconstruido

El 21 de noviembre de 2026 se arrancó una copia byte por byte del bundle
reconstruido en un directorio temporal. Usó el emulador local de Firebase
Auth con el proyecto de demostración `demo-lvtransport-otp`, el buzón de
pruebas y un almacén de reservas nuevo. Los cuatro roles iniciaron sesión
por código. El conductor empezó sin permiso vigente, presentó un documento
de prueba por la API y obtuvo la aprobación de Control Tower.

- La reserva de prueba 47151 recorrió asignación, aceptación, recogida y
  finalización. El worker capturó automáticamente 42,50 EUR simulados y el
  recibo se mantuvo igual después de otros ciclos del worker.
- En la reserva de prueba 19187, el worker liberó la autorización al
  cancelar y la respuesta del cliente no incluyó recibo.
- La prueba comprobó la idempotencia de la creación y la asignación, el
  seguimiento público, la vista de Founder sin datos de contacto y la
  denegación de acciones fuera de los permisos de cada rol.

La prueba integral HTTP terminó con código 0. El servidor temporal y el
emulador se detuvieron al terminar. Se probó el modo de pagos simulados,
con Stripe deshabilitado y sin acceso a los datos del staging activo.

### Recuperación de pagos simulados tras reiniciar el servidor

Una segunda prueba pausó el worker y dejó dos autorizaciones persistidas
en un almacén temporal nuevo. Antes de detener el servidor, verificó por
HTTP que ambas seguían autorizadas después de finalizar la reserva 62780
y cancelar la 33058. Se arrancó el mismo bundle con el mismo almacén y se
reactivó el worker. Sin repetir las acciones de viaje ni confirmar de
nuevo las tarifas, el worker capturó 42,50 EUR simulados para la primera
reserva y liberó la segunda autorización sin emitir recibo. El recibo de
la primera se mantuvo estable durante los ciclos siguientes.

La prueba HTTP terminó con código 0. El emulador de Firebase Auth se
mantuvo activo durante el reinicio del servidor. Stripe permaneció
deshabilitado y el staging activo quedó intacto.

### Conciliación local con GitHub · #418 · 23-11-2026

El entorno local autorizado leyó el repositorio `leonardo-AI-Series`.
`HEAD` y `main` en GitHub coincidían en
`a7708afbdcba16dcef7e146c4501297daab3bdfd`. Antes de actualizar este
registro había 40 archivos modificados y 75 sin seguimiento. El inventario
temporal registra sus rutas y huellas SHA-256 antes de esta actualización.
Las referencias de las PR se descargaron a una copia aislada en
`/tmp/lvtp-418.BLkXLgL5/repo`.

- #410, borrador (`c5108288`): 29 de 59 archivos coinciden byte por
  byte con el árbol local y 30 tienen versiones locales distintas.
- #416 (`588a1512`): su único archivo de referencia visual falta en el
  árbol local.
- #417 (`68fab8df`): sus seis archivos documentales no están incorporados
  en el árbol local.

El puente MONI sigue en modo de solo lectura, con el índice del Minisforum
del 19-11-2026 fuera del umbral de frescura. Su ejecutor limita las escrituras
automáticas a `scratch`. La ejecución de Git local mediante MONI sigue
bloqueada por falta de capacidad autenticada.

Sobre las fuentes locales pasaron 63 pruebas Node, los typechecks de Web,
Admin, Driver y API con el compilador de cada aplicación, y el build Vite
de Web con salida temporal. Queda pendiente respaldar de forma duradera
las fuentes locales, revisar los 30 archivos divergentes y validar un
candidato integrado antes de abrir la PR de conciliación.

### Candidato local de integración · #418

Se preservaron las fuentes locales en un archivo privado con SHA-256 verificado.
La rama local `integration/418` conserva el historial de las PR #410, #416 y
#417. Sobre esa base incorpora las versiones locales de las fuentes operativas,
sus recursos y pruebas. Los cambios a espejos JavaScript, cachés de compilación
y documentos locales ajenos a esta integración se conservaron en el respaldo.
Los manifiestos de dependencias y el lockfile coinciden con #410.

El candidato pasó 63 pruebas Node, 22 pruebas de simulación Python, los
typechecks de Web, Admin, Driver y API, el build Web y la comprobación SHA-256
del archivo histórico de #417. Las pruebas utilizaron las dependencias ya
instaladas. La rama y el inventario completo se guardaron junto al respaldo
privado. Quedan pendientes la revisión de publicación, la PR en GitHub
y la aceptación integral de staging.

### Conciliación Minisforum y GitHub · 25 de noviembre de 2026

La PR #427 incorporó la integración a `main` en `498eefe`. Esta entrada
actualiza los pendientes de publicación y aceptación de las notas anteriores.
El árbol candidato pasó 69 pruebas Node, 22 pruebas Python, comprobaciones de
tipos de Web, Admin, Driver y API, y el build Web. El recorrido HTTP con Firebase
de staging completó una reserva sintética y confirmó su persistencia tras un
reinicio de la API. La repetición en Firefox completó Ride, Control Tower,
Driver y Founder con una sesión nueva después de un HTTP 401 en el primer
intento de inicio de sesión en Ride. La evidencia figura en la PR #427.

La PR #426 incorporó el uso de la revisión nativa del propietario en Spec Guard.
La PR #429 corrigió los falsos positivos de la portada. La tarea #428 registra
el respaldo privado, su restauración verificada y la comparación con GitHub.

La PR #431 añadió la actualización periódica de una copia separada de
`main` en el Minisforum. La primera sincronización terminó correctamente.
El checkout operativo conserva su trabajo local. La actualización de la copia
no publica cambios locales. El workflow de despliegue al VPS sigue pausado.

La [arquitectura de roles](./MONI_ROLE_CONTROL_PLANE.md) resume los controles
vigentes y las propuestas de MONI pendientes de revisión.

### Aceptación de Stripe Checkout en staging

El [plan de aceptación](./LVTRANSPORT_PAYMENT_ACCEPTANCE.md) registra la
verificación de Checkout de prueba. La implementación conserva una sesión
por revisión de tarifa, libera autorizaciones al cancelar y captura al
completar la reserva. En las sesiones de prueba con Fossibot se verificaron
retorno a Ride, recibo, cancelación y nueva aceptación al revisar la tarifa
o perder la autorización.

El candidato incorpora un receptor de notificaciones firmadas que persiste
los eventos antes de conciliarlos. Control Tower registra reembolsos
parciales y totales, con aprobación de otro administrador designado por UID.
Ride muestra el saldo confirmado. Las regresiones HTTP usan un adaptador.
Quedan pendientes la validación con Stripe de estos dos flujos, la designación
del aprobador, el recorrido de ausencia y las decisiones de facturación y
liquidación. Esta propuesta se limita a staging.

Drive puede reportar una ausencia tras llegar al punto de recogida y
Control Tower la confirma o la desestima. La reserva conserva motivo, fecha
y actores. Mientras espera revisión, el viaje permanece en llegada y no
puede iniciarse. La confirmación reutiliza la cancelación y el flujo de
liberación de Checkout. Una prueba HTTP rechazó otros conductores y roles,
verificó el reintento y observó una liberación con cero capturado con un
adaptador. La aceptación con Stripe en el Fossibot queda pendiente.

### Lectura financiera de Founder OS en staging

Founder OS consulta importes observados y persistidos tras una captura
confirmada por Stripe de pruebas. La vista muestra total capturado,
reembolsos confirmados y neto, con referencia, recibo y fecha de
observación. El endpoint de lectura exige Founder activo con
`founder:read` y consulta el almacén sin ejecutar operaciones financieras.
La prueba HTTP verifica el permiso y el neto de cero tras un reembolso
total con el adaptador. Pendiente de aceptación en el Fossibot.

### Continuidad de los cuatro frentes

- Alta: se publicó la recepción de solicitudes verificadas, la revisión
  de Control Tower y la vista de Drive. Se corrigieron los accesos
  directos de ambos portales y se comprobaron las sesiones existentes
  en la app LV instalada del Fossibot F109. La revisión por cambio de
  vehículo se incluye en el candidato. Falta el ensayo con matrícula y
  vigencias verificadas y la activación de la regla para la flota activa.
- Pagos: la vista publicada de aceptación está bajo /aceptacion-lv/ y
  usa Firebase y Stripe aislados. En la app LV, Ride abrió Stripe
  Checkout para la reserva de pruebas 55113. Stripe confirmó 29,25 EUR
  autorizados y 0 capturados. Tras recuperar el servidor temporal,
  Ride mostró la autorización. No se observó la notificación firmada
  en esa ejecución. Quedan la liberación por ausencia y los reembolsos
  con una segunda identidad aprobadora de staging.
- Acceso: el formulario de código de seis dígitos incluye caducidad,
  límite de intentos y comprobación del rol en Firebase. SMTP sigue
  pendiente de aprovisionar. Los enlaces y las sesiones actuales se
  mantuvieron operativos.
- Finanzas: Ride registra solicitudes de factura después de observar
  la captura y Founder OS muestra capturas, reembolsos y la base por
  conductor externo. Falta configurar emisor y proveedor y aprobar
  tratamiento fiscal, comisiones, límites y calendario. No se emitieron
  facturas ni se ejecutaron liquidaciones.

La aceptación funcional se hace en la app LV instalada de
lvtransport.be en el Fossibot, con datos de prueba separados cuando
corresponde. La vista de Stripe requiere el túnel de staging y el
permiso de red local. El candidato pasó typecheck, build de API y
build web. No incluye credenciales ni cambia dependencias o despliegue.

### Seguimiento del pasajero cuando falla la actualización · 05-12-2026

En el candidato integrado `edf7443`, `apps/web/src/pages/CustomerAccount.tsx`
oculta la última ubicación del conductor cuando la consulta falla, marca los
estados conservados como desactualizados y permite reintentar. Identifica el
nombre del conductor y la matrícula por separado cuando el servidor los
devuelve. Al cambiar la identidad verificada, React vuelve a iniciar la vista
de reservas para evitar conservar datos de la cuenta anterior.

Verificados el typecheck web, una compilación Vite en directorio temporal y
28 pruebas de reservas, seguimiento, acceso y almacenamiento de staging.
El cambio sigue en el candidato local. Queda probar en la app instalada del
Fossibot la pérdida y recuperación de conexión durante un viaje asignado,
así como el cambio de cuenta, antes de considerar aceptada esta mejora.

### Caducidad de ubicaciones recibidas con retraso · 05-12-2026

`apps/api/src/modules/bookings/operations.ts` aplica el límite existente de
120 segundos también desde la captura en el dispositivo. Una muestra que
llega tarde deja de estar visible al vencer su antigüedad real. La sesión de
compartición sigue activa y admite una muestra nueva del conductor asignado.

`tests/operational-platform-http.test.mjs` reproduce la incidencia con una
muestra que llega con 110 segundos de antigüedad y verifica su desaparición
y recuperación desde la cuenta del pasajero. La prueba falló antes del
cambio. Después pasaron 35 pruebas HTTP de reservas y operación, además del
typecheck de la API. Cambios locales, sin despliegue. Queda la aceptación
del seguimiento con conexión intermitente en la app instalada.

### Contacto de soporte desde la reserva · 05-12-2026

`apps/web/src/modules/booking/RideSupport.tsx` reutiliza el teléfono y el
correo públicos de LVTransport. Se muestra en el seguimiento público
(`PublicBooking.tsx`) y en cada reserva de la cuenta (`CustomerAccount.tsx`).
Una referencia de reserva devuelta por la API se añade al asunto del correo.
Editar el código en seguimiento elimina la referencia anterior hasta que el
servidor confirme la nueva. El enlace abre el cliente del pasajero y no incluye
direcciones, coordenadas ni otros datos del viaje.

`tests/portal-accessibility.test.mjs` verifica los enlaces públicos y el
asunto con una referencia que conserva sus ceros iniciales. Pasaron 11 pruebas
de accesibilidad, navegación y seguimiento, además del typecheck y la
compilación web. Cambio local, sin envío de correos ni despliegue. Fossibot no
apareció en ADB ni en mDNS, por lo que queda probar los enlaces en la app
instalada con los manejadores de teléfono y correo del dispositivo.

### Precio de ruta en la solicitud pública · 05-12-2026

`PublicBooking.tsx` distingue el precio pendiente del viaje solicitado
del importe publicado como ejemplo para un destino. El catálogo permanece
igual. El formulario no afirma que la referencia se aplique a la dirección de
salida seleccionada. No se modificaron el cálculo, la confirmación de tarifa
ni los pagos.

`tests/portal-accessibility.test.mjs` comprueba la distinción con una solicitud
Gent–Zaventem y la referencia publicada de 80 EUR. Pasaron 11 pruebas de
portales, navegación y MoniRide, además del typecheck y la compilación web.
Queda pendiente una cotización previa basada en el recorrido real y validada
por operaciones. El importe de ejemplo y los valores de distancia y duración
por defecto del motor actual no prueban esa capacidad.

### Recuperación del envío GPS en Drive · 05-12-2026

`apps/driver/src/app/DriverOperations.tsx` mantiene la sesión de
compartición autorizada ante fallos transitorios de red o de GPS y avisa
hasta que se confirma una nueva posición. Una sesión rechazada o un permiso
denegado detienen la compartición y requieren que el conductor vuelva a
activarla. No se crea una sesión nueva de forma automática. El servicio
`driver-gps.service.ts` reinicia su filtro de muestras al iniciar una
observación. `tests/operations-accessibility.test.mjs` verifica los timeouts,
la denegación de permiso y el primer punto al reiniciar.

Pasaron 40 pruebas de operaciones, cliente y API, los typechecks de Driver
y Web y la compilación web. Cambio local. Queda validar la recuperación
con GPS y red reales en el dispositivo instalado.

### Verificación conjunta del candidato local · 05-12-2026

En el candidato integrado `edf7443` con los cambios locales, pasaron los
typechecks de aplicaciones, las 116 pruebas JavaScript del directorio
`tests/` y 17 pruebas TypeScript de Checkout, pagos simulados y ciclo de
reserva. La ejecución de la suite completa requirió acceso a servidores
temporales en loopback. Las pruebas verifican asignación y finalización,
seguimiento persistente, aislamiento por roles, cancelación, caducidad de
autorización y conciliación idempotente. Las escrituras de pago se simularon.

GitHub mantiene #454 abierto en `ae83336d`, con `REVIEW_REQUIRED` y estado
`BLOCKED`. Ese SHA es distinto del candidato local verificado. Fossibot no
aparece en ADB. Persisten la aceptación de la app instalada, la verificación
con el proveedor de prueba activo y la publicación autorizada del candidato.

### Preparación de la entrega integrada · 05-12-2026

El candidato de diciembre incluye la corrección de readiness que ya se
ejecuta en producción. Los archivos Firebase, health, repositorio,
`dependency-readiness.ts` y la prueba HTTP se recuperaron del parche
verificado del despliegue anterior. La nueva entrega conserva las sondas
de autenticación Firebase y lectura de reservas. La rama de entrega se
prepara sobre el candidato integrado que contiene el `main` remoto
`e66c905`. La revisión independiente del último push continúa siendo
requisito de la rama protegida.

### Apertura del portal sin conexión · 05-12-2026

El arranque Web registra el service worker bajo el prefijo del build. Si
una navegación falla por falta de conexión, el worker devuelve una página
503 con instrucciones para reconectar y esperar la confirmación de una
reserva. No conserva formularios, respuestas de la API ni estados de viaje.
El worker raíz no actúa en Recorrido y elimina únicamente su caché antigua
`lvtransport-v3`.

Verificados typecheck, build y las pruebas de ámbito y navegación. Chrome
a 390 px mostró el aviso offline y volvió al formulario al recuperar la
red. La navegación a Recorrido no fue interceptada por el worker raíz.
Este cambio local viene después de la PR #460 y no forma parte de ella.
La aceptación física en Fossibot sigue pendiente.

### Un viaje con la misma referencia hasta el recibo · 05-12-2026

`apps/api/src/modules/payments/staging-checkout.test.ts` ejecuta, por HTTP
en loopback, el alta autenticada, confirmación y aceptación de tarifa,
asignación, recogida, finalización, seguimiento y captura de una sola
reserva sintética. Al cerrar el servidor y abrir otro sobre los mismos
archivos temporales, el pasajero conserva el recibo y Founder conserva
la captura bajo la misma referencia. El proveedor simulado registró
una sola captura. Pasaron 17 pruebas de Checkout y pagos y el typecheck
de API. Prueba local posterior a la PR #460; la aceptación de dispositivo
y del proveedor de prueba activo sigue pendiente.

### Cancelación de pasajero con estado desactualizado · 05-12-2026

Si falla una cancelación, `CustomerAccount.tsx` recarga el estado de la
reserva. Solo muestra una cancelación confirmada si la API devuelve esa
misma reserva cancelada con una versión posterior. Si ya fue asignada,
explica en neerlandés que es necesario contactar con LVTransport. Si la
lista está desactualizada por un error de carga, deshabilita la acción
hasta verificar de nuevo el estado.

`tests/operational-platform-http.test.mjs` reproduce la asignación entre
la lectura inicial del pasajero y su intento de cancelar. Ambos intentos
con versión anterior y actual son rechazados y el viaje sigue asignado.
Pasaron 33 pruebas de operación y portal, typecheck y compilación Web.
Cambios locales posteriores a la PR #460, pendientes de aceptación en
la app instalada.

Chrome a 390 px verificó también la recuperación de la interfaz con una
identidad sintética. Tras perder la respuesta de cancelación, Ride hizo
una sola solicitud de cancelación y comprobó el estado con una nueva
lectura. Mostró el contacto de soporte con la referencia correcta cuando
el viaje ya estaba asignado. Al recibir el estado cancelado de la API,
mostró la confirmación y retiró el botón. El ensayo no conectó a Firebase.

### Conflictos de despacho en Control Tower · 05-12-2026

Control Tower vuelve a leer las reservas y la disponibilidad al terminar
una operación, incluso si la API la rechaza. Si una asignación devuelve
HTTP 409, borra la selección de esa reserva y conserva el mensaje del
intento. Si falla la actualización, muestra que la vista puede estar
desactualizada y deshabilita la asignación hasta que vuelva a cargar.

Pasaron 30 pruebas de interfaz y HTTP local, incluida la protección del
servidor contra asignaciones simultáneas y el bloqueo de la asignación
en una vista desactualizada. Cambio local posterior a la PR #460.

### Reintento de reserva tras perder la respuesta · 05-12-2026

`booking-request.ts` limita la espera del envío como invitado y conserva,
durante la visita al formulario, la clave de idempotencia de cada solicitud
normalizada. `PublicBooking.tsx` reutiliza esa clave al volver a los mismos
datos, aunque el pasajero haya intentado enviar una edición intermedia.
Un cambio de identidad no reutiliza la solicitud. La interfaz anuncia una
confirmación solo si la API devuelve un éxito y una referencia válida.

`tests/public-booking-client.test.mjs` verifica la pérdida de respuesta,
el reintento con la misma clave, el rechazo al cambiar de cuenta y la
distinción entre validación rechazada y resultado incierto. Pasaron 12
pruebas, el typecheck y el build web. En Chrome a 390 px, con API simulada
y tráfico externo bloqueado, se reprodujo el ciclo pérdida-edición-reintento
y se obtuvo una sola reserva de prueba con la referencia original.
Cambios locales, pendientes de integración y publicación.

### Conflicto de clave durante un reintento · 05-12-2026

El repositorio de reservas devuelve la referencia anterior cuando la clave
se reutiliza para el mismo viaje, incluso después de reiniciar un proceso.
Si esa clave se presenta para otro viaje, las rutas de alta pública y
autenticada responden HTTP 409 con `BOOKING_REQUEST_CONFLICT` sin devolver
la referencia anterior ni escribir otra reserva. La deduplicación entre
claves distintas conserva la ventana existente. El repositorio de archivos
sigue requiriendo un único proceso escritor; la prueba de reinicio no
demuestra coordinación entre varios procesos escritores.

Pasaron 42 pruebas HTTP y de cliente y los typechecks de API y Web.
El caso de un destino distinto con la misma clave falló antes de la
corrección, devolviendo HTTP 201. Cambio local, sin desplegar.

### Seguimiento ante pérdida de conexión · 05-12-2026

El cliente compartido distingue entre una referencia desconocida y una
consulta que no se pudo confirmar por desconexión, tiempo de espera o una
respuesta inválida. El asistente Moni Ride bloquea la edición durante la
consulta y retira el resultado anterior al editar la referencia. El
formulario de reserva ya invalida las consultas pendientes al cambiar la
referencia, incluidas las que todavía pueden responder.

Verificados typecheck Web y las pruebas de cliente y accesibilidad,
incluida la referencia confirmada en el asunto del correo de soporte.

### Confirmación de posición en Drive · 05-12-2026

Drive muestra la hora de recepción de la última posición que confirmó la
API para la sesión GPS actual. Al iniciar, indica que espera la primera
confirmación. Si falta la confirmación, conserva la sesión y espera una
posición nueva. Un envío anterior que falla después de una respuesta más
reciente no sustituye el estado mostrado.

Pasaron 31 pruebas de interfaz y HTTP local, incluida la respuesta
incompleta o de otra sesión y la llegada de respuestas fuera de orden.
Verificados typecheck de Drive y compilación Web. Pendiente comprobar la
sesión GPS con el rol de conductor en el Fossibot.

### Caducidad de la posición en Ride y Control Tower · 05-12-2026

Ride y Control Tower ocultan la posición al llegar a los 120 segundos
desde la captura o recepción, lo que suceda primero. La caducidad se
aplica aunque la API deje de responder. El mapa y la fila de Control
Tower usan el mismo filtro y retiran las coordenadas si falla la
actualización o el viaje termina.

Se verificaron los typechecks de Web y Control Tower, la compilación Web
y las pruebas HTTP y de interfaz. La prueba con reloj simulado verifica
la retirada en el plazo exacto sin una respuesta nueva.

### Ámbito del service worker en Recorrido · 05-12-2026

La entrada Web importa el registro del service worker desde un módulo
propio. La compilación de Recorrido seleccionaba la copia JavaScript
anterior de `pwa`, que apuntaba a la raíz. El módulo ahora toma la ruta
base de la compilación, tanto en Recorrido como en la Web pública.

En Chrome a 390 px, Ride, Drive y Control Tower mostraron el entorno de
prueba. El worker quedó activo bajo `/aceptacion-lv/recorrido/`. Sin red,
Ride devolvió HTTP 503. Al restaurar la conexión volvió a abrir. La
verificación aislada bloqueó el tráfico externo.

### Cotización y formato de seguimiento · 05-12-2026

Los puntos públicos de consulta de mapas bajo `/api/v1/maps` y
`/api/maps` devolvieron HTTP 404. La API respondió 200 en readiness.
El cálculo interno actual usa valores por defecto cuando no se ha
calculado un trayecto. La Web presenta el catálogo como ejemplo y la
estimación de una ruta real sigue pendiente de una fuente de rutas y
reglas tarifarias validadas por operaciones.

El cliente de seguimiento ahora valida los mismos formatos que la API:
cinco dígitos, incluidos ceros iniciales, o la referencia heredada
`LV-[identificador]-[seis hexadecimales]`. Las pruebas verifican ambos
formatos y que los códigos inválidos no generan una solicitud.

### Retorno de Stripe a Recorrido · 05-12-2026

Checkout de prueba admite las rutas de aceptación de
`/aceptacion-lv` y `/aceptacion-lv/recorrido` como destinos exactos
de retorno. El acceso desde la red privada de ambos usa la misma
comprobación de origen. Se conserva el acceso local de pruebas.
La instalación activa conserva el destino raíz de aceptación hasta
que se autorice la activación del paquete de Recorrido con su ruta.

Con una API temporal y proveedor simulado, Chrome mostró la tarifa
confirmada de 42,50 EUR, volvió al Ride de Recorrido, observó la
autorización, completó el viaje y mostró un recibo por una sola captura.
Control Tower mostró la liquidación correspondiente. Las pruebas
también rechazaron destinos no autorizados y verificaron el retorno
en éxito y cancelación. No se usó Stripe real en este ensayo.

### Corrección del endpoint readiness en staging · 06-12-2026

El servidor aislado de Recorrido exponía `/health`, pero no
`/api/v1/health/readiness`; por eso las verificaciones de readiness daban
404. Añadí la ruta de staging con la sonda de Auth Firebase por UID sintético
y lectura de la persistencia existente. La respuesta identifica el entorno de
staging, desactiva caché y devuelve 503 si falta una dependencia. La sonda no
crea ni modifica cuentas o reservas.

La prueba HTTP de staging verifica readiness 200, las dependencias, el UID
sintético y `Cache-Control: no-store`; también verifica 503 cuando falta la
persistencia. Pasaron las cinco pruebas de `tests/staging-checkout-auth.test.mjs`
y el typecheck y build de API. El primer paquete usó CommonJS y el servicio
ESM lo rechazó; Leónidas registró el fallo y restauró el servicio previo.
Reempaqueté el mismo commit en formato ES module. La segunda activación terminó
`EXECUTED` con recibo `89a218aafaf94599b0f91936a0464546`, huella del paquete
`5db042f37f4be5d0dbcf2f9ea4aa3e52f6a07d2329d596e1bac16ad5ebcfdcb5` y 254
archivos verificados. El rollback conserva la entrega anterior en
`/var/www/lvtransport-web/aceptacion-lv/.recorrido-89a218aafaf94599b0f91936a0464546`.
Tras la activación, `/health` y `/api/v1/health/readiness` responden 200;
readiness informa `READY`, Firebase Auth `passed` y persistencia `passed`.

La credencial de Firebase disponible en Minisforum solo permite lectura.
Con ella se confirmó que `leo.vargas@outlook.be` no existe; `createUser`
respondió `auth/insufficient-permission`, por lo que Firebase no creó nada.
El archivo de reasignación Driver encontrado no coincide con esta cuenta y
quedó intacto. No se cambió ninguna cuenta, no se envió correo y no se marcó
un correo como verificado. La aceptación de Drive en el Fossibot sigue
pendiente hasta disponer de una identidad Firebase staging con permiso de
escritura autorizado para esta alta, enviar el flujo de verificación y
completar el acceso en la app instalada. Producción no se tocó.

### Plan A–Z · inventario B y regresiones E/F/I · 06-12-2026

El inventario MONI de solo lectura (recibo `67d2c227bd15ccac5d050c78b0318f6b`)
confirmó Minisforum, Aspire y Viviana accesibles. Minisforum tiene Ethernet
activo en `enp196s0`, Tailscale `Running` y sus servicios MONI activos. F109,
Aspire, Viviana y VPS aparecieron online; Galaxy no. El WebAPK F109
`org.chromium.webapk.aca27a7c486cdc402_v2` está instalado (versión 2), el
dispositivo responde por ADB y conserva `host-27 tcp:44224 tcp:44224`. La API
de staging respondió `/health` y `/api/v1/health/readiness` 200; Checkout
indica Stripe test y `emailCode:true`.

Ollama respondió en Minisforum, Aspire y Viviana con diez modelos instalados
en cada nodo y Devstral disponible; la inferencia no se probó. El resumen de
nodos fue `PARTIAL`: Aspire/Viviana no tienen servicios MONI locales
registrados en el perfil y varios probes de peers expiraron por límite de
salida o tiempo. La revisión de perfiles de nodo sigue pendiente; no se
intentó reparar su red ni tocar Galaxy.

En E, pasaron 39 pruebas HTTP de reservas y operaciones: idempotencia,
persistencia tras reinicio, asignación, cancelación, expiración, ausencia,
seguimiento, GPS, avisos y separación de roles. En F, pasaron 38 pruebas de
fronteras de autenticación, Founder, Drive/Tower, navegación y accesibilidad.
En I, las pruebas aisladas de email-code pasaron; la operación real de alta
Driver quedó denegada con `auth/insufficient-permission`, así que no se
considera habilitada la identidad ni realizada entrega por buzón.

La tarea D no produjo evidencia visual nueva en este paso porque el F109 no
estaba en la LV WebAPK y tenía una llamada activa; no se interactuó con el
teléfono. Mantener como evidencia anterior Ride, Control Tower y Founder
sobre 69995. D/G requieren reanudar acceptance cuando el Fossibot esté
disponible; H requiere que Galaxy vuelva online.

En E pasaron 39 pruebas HTTP de operaciones y del ciclo integrado. En F
pasaron 38 pruebas de auth, Founder, Drive/Tower, accesibilidad y rutas. En J
pasaron 19 simulaciones de Checkout/pagos más cinco de persistencia y
seguridad del servidor de staging. Incluyeron autorización, webhook firmado,
captura una sola vez, liberación idempotente, conciliación tras reinicio y
reembolso simulado; no se usó Stripe real.

En S, la suite completa `tests/*.test.mjs` pasó 155/155, incluidos los
recorridos de portal, MONI Ride, soporte, permisos, avisos y readiness. Las
19 pruebas TypeScript de Checkout/pagos también pasaron. API typecheck/build
pasaron. Esto cubre simulación automatizada, no sustituye la acceptance en
las apps LV instaladas.

S queda verificada técnicamente, con aceptación móvil pendiente. O/P/R
esperan decisiones de lanzamiento Q; K/M requieren una segunda identidad
financiera. I/L/N/Drive requieren identidad Firebase de staging con permiso
de escritura y verificación por correo. D/G esperan el uso seguro del F109;
H espera que Galaxy vuelva online. No publicar producción ni ejecutar pagos
reales.

### Drive autenticado y cierre seguro de respuestas pendientes · 07-12-2026

La cuenta Drive autorizada completó entrega y canje de correo en staging.
En el F109, dentro de la WebAPK LV asociada a lvtransport.be, Recorrido
mostró la portada aprobada y posteriormente «Operational access verified
by the server.». La sesión seguía activa a las 21:42 UTC. No se almacenaron
códigos ni tokens. Esta evidencia supera el bloqueo histórico de cuenta
Driver ausente para esa identidad; no certifica el resto de portales.

La app muestra «Geen aanvraag» y ningún viaje asignado. GPS físico sigue
pendiente de habilitación válida de conductor/vehículo y viaje de staging.
Se solicitaron los datos reales; no se inventaron fechas ni se concedieron
permisos. El trabajo visual continúa pausado.

Se verificó el candidato exacto del PR #472:
`0d572fa90be73e9c7f5b614e96306fb905e3b3f5`, árbol
`6732b9fc15be6b8fe3f70de5c4af894a06e3e6a0`, en copia aislada
`/tmp/lvtp-gps-audit-20261207`. Las 47 pruebas de GPS, operación HTTP y
cliente pasaron. Cubren recuperación de errores GPS temporales, rechazo
de conductor no asignado, ocultación de ubicación caducada y sesiones de
compartición antiguas; son pruebas sintéticas, no un trayecto físico.

Se reprodujeron dos fallos del cliente: una respuesta cuyo cuerpo llegaba
después del logout o de otro HTTP 401 todavía devolvía datos operativos.
El cliente ahora comprueba de nuevo el cierre tras leer el cuerpo, antes
de devolver datos o registrar presencia/GPS. Las dos regresiones fallaron
antes y pasaron después. No cambia endpoints ni permisos del servidor.

Validación: 62 pruebas enfocadas de autenticación/operaciones/GPS pasaron;
al añadir la regresión ya verificada de caducidad, intentos y revocación del
código, la suite de correo pasó 4/4 (63 casos distintos entre esas suites).
Typecheck y build de API, Web, Admin, Driver y Business pasaron con el
verificador de snapshots; manifiesto local
`/tmp/lvtp-source-build-3ob0diju/manifest.json`. Un intento directo con el
compilador raíz se detuvo por TS5101; el verificador usa las herramientas
existentes de cada aplicación y pasó sin modificar dependencias/configuración.

Archivos de esta entrega:
- `packages/auth/src/services/operations-client.ts`: descartar respuestas
  tardías después del cierre de sesión.
- `tests/operations-client.test.mjs`: regresiones de logout/revocación durante
  lectura del cuerpo.
- `tests/auth-session-http.test.mjs`: caducidad, agotamiento de intentos,
  revocación y separación de portales del código.
- `docs/architecture/LVTRANSPORT_IMPLEMENTATION_STATUS.md`: evidencia,
  dependencias y continuidad.

Sin cambios de infraestructura, roles, credenciales, variables de entorno,
dependencias o diseño. Sin sustitución de API por comportamiento ficticio.
Pendiente de revisión/integración y aceptación en la app; no desplegado.
Siguiente acción independiente: comprobar el estado de CI del candidato;
la prueba física de GPS espera la habilitación y el viaje indicados.

### T · Recuperación de código comprobada e inventario VPS · 07-12-2026

El PR #473 (`8ef568b834f63319ce5dc7e6f344e0f78ba99bd0`) completó
las dos ejecuciones GitHub `validate-web-build` con success. Sigue en borrador
y sin merge/despliegue.

En una copia aislada de #472 se reprodujeron fallos de respaldo: el
manifiesto se modificaba después de calcular su checksum, no se generaba
el archivo externo documentado para restauración y los worktrees enlazados
omitían el bundle Git. Se corrigieron sin tocar servicios ni despliegues.
La restauración comprueba integridad antes de exponer la copia, rechaza
destinos con contenido y confina la extracción al snapshot.

Seis regresiones con repositorios desechables pasaron: integridad del
respaldo terminado, restauración y alteración del archivo fuente, preservación
de destino existente, bundle de worktree, checksum corrupto y rutas que
intentan salir del snapshot. `bash -n` y `git diff --check` pasaron.

Ensayo real de código, exclusivamente local:
- Base: `0d572fa90be73e9c7f5b614e96306fb905e3b3f5` más las correcciones
  de scripts y sus pruebas, en `/tmp/lvtp-backup-recovery-20261207`.
- Respaldo: `/tmp/lvtp-recovery-drill-20261207/lvtp-snapshot-20261207T214832Z.tar.gz`.
- SHA-256: `0cd56f29bd759dce3799775f135ecaa43d1086714d509037e5eda74991e8bb66`.
- Preview verificado: `/tmp/lvtp-recovery-preview-20261207/snapshot-20261207T214832Z`.
- Git y fuente restaurados en `/tmp/lvtp-restored-source-20261207`.
  Con las dependencias ya instaladas enlazadas, typecheck/build de API, Web,
  Admin, Driver y Business pasaron. No se verificó reinstalación desde red.
- Manifiesto de compilación: `/tmp/lvtp-source-build-78g3_15g/manifest.json`.

Inventario VPS por SSH de solo lectura: PM2 tiene `lvtransport-api` online,
entrada `/opt/lvtransport/releases/20261116-r1/api/server.cjs` y CWD
`/opt/lvtransport/shared`; este último contiene `.data`.
`/var/www/lvtransport-web` existe y `/var/www/lvtransport-api` no existe.
Por tanto, el respaldo de /var/www por sí solo no cubre la API ni sus datos.
Hay respaldos en `/home/ubuntu/lvtp-backups`, pero este inventario no demuestra
su integridad, consistencia ni restauración. Se corrigió el protocolo para
incluir las rutas observadas. No se leyeron contenidos de credenciales, no
se ejecutó `pm2 save` y no se cambiaron servicios, configuración ni datos.

Archivos de esta entrega y motivo:
- `scripts/backup/lvtp-backup.sh`: sellado, archivo restaurable y Git worktree.
- `scripts/backup/lvtp-restore-preview.sh`: restauración aislada con verificación.
- `scripts/backup/lvtp-restore-check.sh`: comprobar integridad antes del ensayo.
- `scripts/backup/test_backup_recovery.py`: seis regresiones reproducibles.
- `docs/operations/backups/LVTP_BACKUP_RECOVERY_PROTOCOL.md`: procedimiento y
  rutas actuales observadas.
- `docs/architecture/LVTRANSPORT_IMPLEMENTATION_STATUS.md`: trazabilidad.

T permanece parcial: falta snapshot consistente y restauración aislada de
los datos/configuración operativos con el operador, no solo el código.
No se modificaron archivos de infraestructura, diseño o aplicación ni se
sustituyó una API real por comportamiento de demostración. Siguiente paso:
revisión del parche de recuperación y preparación de las verificaciones U
contra las rutas reales, manteniendo pendiente la aceptación GPS.

### J · Conciliación con Ride cerrado y sin webhook nuevo · 07-12-2026

Se añadieron dos regresiones sobre el candidato exacto #472
`0d572fa90be73e9c7f5b614e96306fb905e3b3f5`. El cliente acepta la tarifa,
el proveedor sintético autoriza el importe, Ride deja de consultar y luego
el estado persistido del viaje cambia a completado o cancelado. Se recrea
el servicio usando los mismos archivos y se ejecuta su tarea programada.

Resultados comprobados en las rutas y persistencia reales con proveedor
sintético: completado captura 35,25 EUR una sola vez; cancelado libera la
autorización sin cobro. Nuevos barridos y otra recreación del servicio no
repiten la mutación. Founder concilia el importe correcto y al volver a
abrir Ride se observa el estado ya resuelto. Ninguna de esas conciliaciones
depende de una consulta del cliente o de un webhook nuevo.

Las 21 pruebas de Checkout/pagos pasaron. Typecheck y build de API pasaron,
con salida aislada en `/tmp/lvtp-payment-closure-api-build`.
`git diff --check` pasó. No se modificó lógica de ejecución, endpoint,
ciclo de reserva, credenciales, roles, infraestructura o diseño. No se usó
Stripe real ni se ejecutaron cobros reales.

Archivos de esta entrega:
- `apps/api/src/modules/payments/staging-checkout.test.ts`: dos escenarios
  de conciliación automática con cliente ausente y recreación del servicio.
- `docs/architecture/LVTRANSPORT_IMPLEMENTATION_STATUS.md`: evidencia y límites.

La aceptación financiera en la app sigue parcial. K/M necesitan que Leonardo
identifique la segunda cuenta aprobadora de staging; O/P/R necesitan los
datos fiscales, proveedor y reglas de comisión/liquidación de Q. Se solicitaron
esos valores concretos, sin inventarlos ni conceder permisos. N/G/H/W mantienen
la dependencia de cuentas/sesiones y habilitación válida para el recorrido
físico. T espera autorización explícita para la copia privada del respaldo;
Spec Guard espera un recibo publicado directamente por el propietario.

### V · Preparación técnica conjunta de #473, #474 y #475 · 07-12-2026

Se verificaron los doce blobs de entrada contra GitHub antes de combinar:
#473 `8ef568b834f63319ce5dc7e6f344e0f78ba99bd0`,
#474 `aeacb1a6189fe9c44532f8e68fb06b4dcbdb8fa6` y
#475 `b6d75771ffc9a0eaaa828896c2577a18a468439d`.
Comparten la base #472 `0d572fa90be73e9c7f5b614e96306fb905e3b3f5`.
La copia aislada `/tmp/lvtp-integrated-review-20261207` conserva los nueve
archivos de código, pruebas y protocolo sin cambios respecto a esos blobs.
El registro común conserva las tres secciones añadidas, sin sobrescribirlas.

Validación conjunta: 158 pruebas Node, 21 de Checkout/pagos y seis de
recuperación pasaron (185 en total). Typecheck y build de API, Web, Admin,
Driver y Business pasaron. `git diff --check` pasó. Manifiesto:
`/tmp/lvtp-source-build-rsej6rp7/manifest.json`, hash de fuentes compiladas
`22acee973edf3b1d1179e72f85758ba072505b3864634c29ee13a7bb63e2277b`.
Las pruebas usan datos/proveedores sintéticos y copias temporales; no
contactaron Stripe real ni movieron dinero.

Archivos del candidato conjunto:
- `packages/auth/src/services/operations-client.ts`: cierre ante respuestas tardías.
- `tests/operations-client.test.mjs`: regresiones del cierre/revocación.
- `tests/auth-session-http.test.mjs`: límites y vigencia del código.
- `apps/api/src/modules/payments/staging-checkout.test.ts`: conciliación sin Ride.
- `scripts/backup/lvtp-backup.sh`: integridad, archivo y soporte worktree.
- `scripts/backup/lvtp-restore-preview.sh`: extracción aislada y verificada.
- `scripts/backup/lvtp-restore-check.sh`: integridad previa a restaurar.
- `scripts/backup/test_backup_recovery.py`: seis regresiones de recuperación.
- `docs/operations/backups/LVTP_BACKUP_RECOVERY_PROTOCOL.md`: procedimiento actual.
- `docs/architecture/LVTRANSPORT_IMPLEMENTATION_STATUS.md`: evidencia consolidada.

Esta preparación técnica no cierra V ni W: siguen pendientes el recorrido
físico con conductor/vehículo habilitados, la segunda identidad de reembolso,
las decisiones fiscales/comerciales y la aceptación del candidato. La copia
de datos de producción sigue pendiente de autorización explícita tras el
rechazo de la revisión automática; no se transfirió el respaldo. Spec Guard
requiere el recibo directo del propietario diagnosticado en #472. No se
modificó ese PR, producción, roles, credenciales, dependencias, endpoints ni
el trabajo visual pausado. No se sustituyó una API real por comportamiento
ficticio. La consolidación de revisión se prepara en #473, sin merge a main
ni despliegue.
