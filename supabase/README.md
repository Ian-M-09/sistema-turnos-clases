# Scripts SQL de la base

Estos scripts recrean la base de datos desde cero (por ejemplo, en el
proyecto de Supabase de otra cuenta).

## Cómo usarlos
1. Abrir el SQL Editor del proyecto de Supabase.
2. Correr los archivos **en orden de número**, uno por uno:
   - `001_tablas_iniciales.sql`: tablas disponibilidad, turnos y chats, con RLS activado.
   - `002_duracion_minutos.sql`: columna duracion_minutos (60 o 30).
   - `003_politica_lectura_disponibilidad.sql`: lectura pública de disponibilidad.
   - `004_reservas.sql`: borra turnos y chats; crea reservas, reserva_horarios y chats (apuntando a reservas).
   - `005_configuracion.sql`: tabla de una fila con el depósito por hora, CBU, alias y titular (lectura pública).
   - `006_crear_reserva.sql`: función crear_reserva (valida, ocupa los lugares y crea la reserva, todo o nada).
   - `007_storage.sql`: buckets privados comprobantes y apuntes, y la política de subida de anon.
   - `008_archivos_reserva.sql`: varios apuntes por reserva; crear_reserva verifica los archivos en Storage.
   - `009_profesores_alumnos.sql`: tablas profesores (reemplaza a configuracion), materias y alumnos; función verificar_alumno; crear_reserva recibe el DNI.
   - `010_usuarios_profesores.sql`: tabla que vincula cada cuenta de Supabase Auth con su profesor y función mi_profesor_id(). Al final tiene los pasos a mano (apagar el registro, crear las cuentas y vincularlas).
   - `011_horarios_admin.sql`: funciones cargar_horarios (arma los horarios de un día por rango) y dar_de_baja_horario (solo si no tiene reservas pendientes ni confirmadas). Solo para profesores.
   - `012_reservas_admin.sql`: estado cancelado (con cancelado_en y devolucion); cada profesor lee sus reservas, sus horarios y sus archivos; función cambiar_estado_reserva (confirmar, rechazar, cancelar).
   - `013_alumnos_admin.sql`: los profesores pueden leer, registrar y editar (bloquear) alumnos. No se pueden borrar.
   - `014_mis_datos.sql`: deposito_por_hora pasa a precio_por_hora (y crear_reserva se recrea); cada profesor edita su nombre, precio, CBU, alias y titular; checks de formato del CBU (22 números) y el alias.
   - `015_antiabuso.sql`: tabla intentos_dni; verificar_alumno y crear_reserva frenan a una IP que probó 10 DNIs inexistentes en 15 minutos; máximo 1 reserva pendiente_pago por alumno (verificar_alumno avisa con tiene_pendiente; crear_reserva devuelve NULL si el DNI no existe).
   - `016_vencimiento.sql`: columnas vencida y devuelto_en; vencer_reservas_pendientes (las pendientes de más de 30 minutos pasan a rechazado, vencidas y con devolución, y liberan sus lugares); marcar_devuelta para el profesor; pg_cron la corre cada minuto y limpia su historial todos los días. Si `create extension pg_cron` da error, activarla en Integrations → Cron.
   - `017_clase_dada.sql`: columna dada_en en reservas; marcar_clase_dada para que el profesor marque (o desmarque) una clase confirmada que ya empezó.
   - `018_telegram.sql`: pg_net; tablas cerradas telegram_profesores (chat_id de cada profesor) y ajustes (url_panel); trigger diferido avisar_reserva_nueva que manda el aviso por Telegram al crearse una reserva; cambiar_estado_reserva no deja cancelar una clase dada. Antes, guardar el token del bot en Vault a mano: `select vault.create_secret('TOKEN', 'telegram_bot_token');` (nunca en el repo).
   - `019_recordatorio_sabados.sql`: recordar_cargar_horarios(profesor) manda por Telegram el recordatorio de cargar la semana siguiente, con cuántos horarios ya hay cargados; pg_cron lo corre los sábados a las 13:00 (profesora) y 18:00 (profesor) de Argentina.
   - `020_chats_admin.sql`: cada profesor lee, crea (solo en reservas confirmadas) y actualiza los chats de Gemini de sus reservas. Lo usa la Edge Function gemini con la sesión del profesor.
   - `021_limpieza.sql`: columna archivos_borrados_en; reservas_para_limpiar (clase de hace más de 30 días, salvo pendientes y vencidas sin devolver) y archivos_para_limpiar (sus archivos + huérfanos de más de 1 día). Solo para service_role: las usa la ruta /api/limpieza, que borra con la API de Storage.
   - `022_recordatorio_limpieza.sql`: archivos_para_limpiar deja afuera los .emptyFolderPlaceholder; enviar_telegram (función común para mandar un Telegram a un profesor); recordar_limpieza avisa el día 15 si hay algo para limpiar (pg_cron: 13:00 profesora, 18:00 profesor, hora de Argentina).
   - `023_menos_intentos_dni.sql`: dni_bloqueado_por_intentos baja el límite de 10 a 3 DNIs inexistentes por IP en 15 minutos (sin captcha).
   - `024_seguridad.sql`: tabla cerrada subidas_firmadas; permiso_subida (solo service_role, la usa la ruta /api/subir) valida el DNI, el límite por IP, bloqueo, reserva pendiente y máximo 6 URLs de subida por alumno en 30 minutos; verificar_alumno devuelve solo la inicial del nombre.
   - `025_cerrar_subidas_anon.sql`: borra las políticas "anon sube comprobantes" y "anon sube apuntes". **Correrlo recién cuando la página con /api/subir esté publicada.** En una base nueva, se corre directamente después de 024.
   - `026_tope_diario_subidas.sql`: permiso_subida suma un máximo de 20 URLs de subida por alumno cada 24 horas (además de las 6 cada 30 minutos).
   - `027_limite_textos_reserva.sql`: reservas acepta como máximo 500 caracteres en notas y 60 en anio_cursando.
   - `028_bot_por_profesor.sql`: enviar_telegram usa el token propio de cada profesor (`telegram_bot_token_1` o `telegram_bot_token_2` en Vault) y, si no existe, el común `telegram_bot_token`. avisar_reserva_nueva y recordar_cargar_horarios pasan a enviar por esa función.
   - `029_anticipacion_3_horas.sql`: crear_reserva acepta reservas con al menos 3 horas de anticipación (antes 24). Las 24 horas quedan solo para la devolución del dinero. Correrlo antes de publicar la página que muestra esos horarios.
   - `030_materias_por_profesor.sql`: los profesores agregan y eliminan sus materias desde el panel; cada materia puede tener descripción y precio por hora propio o usar el precio general del profesor. Actualiza crear_reserva para guardar el monto correcto.

   - `032_reservas.sql` se aplica una vez después de 030 en una base de prueba. Omitir 031. Requiere las políticas y restricciones originales. Las materias existentes quedan generales. Las columnas nulas de alumnos y bloques indican acceso general. Al confirmar un pago con varias fechas se conserva la primera reserva como raíz y se vinculan las demás mediante `pago_origen`. Cada clase tiene su importe proporcional y plazo de devolución. Los archivos se conservan hasta que pase el plazo de limpieza de la última fecha. Realtime publica solo la revisión de cupos si existe la publicación `supabase_realtime`.

   - `033_notificar_cupos.sql` se aplica después de 032. Corrige el aviso de cambios de disponibilidad cuando se exigen actualizaciones con `WHERE`. Si ya aplicaste 032, ejecutá solo 033.

   - `034_grupos.sql` se aplica una vez después de 033. Probar primero en una copia con datos ficticios. Cambia las restricciones de duración e inicio en disponibilidad para que los grupos admitan intervalos completos, manteniendo la unicidad de los bloques generales. Agrega el precio por paquete, los grupos, las referencias desde disponibilidad y reservas y las funciones para administrar grupos, consultar e inscribir.

### Grupos y paquetes

En Materias, elegir la opción de paquete, definir el importe común y guardar. En Administrar grupos, elegir Crear grupo. Agregar las fechas del período o días sueltos y revisar la lista antes de guardar. Cada grupo admite una clase por día y se puede restringir adicionalmente a alumnos de la materia. Los enlaces HTTPS se leen desde la cuenta del profesor. La confirmación de WhatsApp se envía manualmente como en las reservas comunes.

- Los encuentros se generan directamente. Para la modalidad presencial se requiere una franja sin horarios generales ni otros grupos presenciales. Solo pueden coincidir profesores distintos en modalidades distintas.
- La inscripción tardía incluye todas las clases futuras al precio completo. Se conservan las tres horas de anticipación online para el próximo encuentro. La carga manual confirma las fechas futuras sin cobro. Tras la confirmación, el importe se distribuye por fecha para el registro de clases. Las cancelaciones individuales del alumno no generan devolución. El vencimiento de un pago pendiente conserva la política anterior.
- Los grupos sin historial se pueden eliminar o editar por completo. Con reservas, reprogramar cada fecha desde el grupo conserva los vínculos originales. El panel ofrece enlaces de WhatsApp para avisar a los inscriptos.

### Verificación local de 032 a 034

Desde la raíz en PowerShell, con Node instalado, estas pruebas crean una base en memoria y simulan Auth y Storage. No leen las variables del sitio ni hacen transferencias.

```powershell
$tmp = Join-Path $env:TEMP 'turnos-test-032'
npm.cmd install --prefix $tmp --ignore-scripts --no-audit --no-fund @electric-sql/pglite
$env:NODE_PATH = Join-Path $tmp 'node_modules'
node pruebas/reservas032.cjs
```

### Revertir 030

`031_deshacer.sql` es un rollback opcional, no se corre como parte del orden normal. Solo elimina las columnas de precio y descripción si todavía no tienen datos; si ya se cargaron, se detiene para evitar perderlos. Después de ejecutarlo, hay que volver a publicar la versión del sitio anterior a 030.

## Edge Functions
- `functions/gemini/index.ts`: genera el material con Gemini. Se despliega desde el panel de Supabase (Edge Functions → Deploy a new function → Via Editor, con el nombre `gemini`) o con la CLI. Secretos: `GEMINI_API_KEY_1`, `GEMINI_API_KEY_2` y, opcionales, `GEMINI_MODELO` y `GEMINI_MODELO_RESPALDO`.

## Regla
Todo cambio nuevo en la base va en un archivo nuevo con el número que
sigue (`004_...sql`, `005_...sql`). Los archivos que ya se corrieron
no se editan.
