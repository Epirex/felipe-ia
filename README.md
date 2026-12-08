# Bot de WhatsApp - Municipio (Felipe)

Chatbot simple que responde preguntas frecuentes por WhatsApp usando un número propio. Hecho con **Baileys**, que NO usa navegador (a diferencia de whatsapp-web.js), por lo que es mucho más liviano y estable.

## Requisitos Locales
- Node.js 22.5 o superior instalado en tu compu ([nodejs.org](https://nodejs.org))
- Tu celular con WhatsApp y conexión a internet

## Instalación (una sola vez)

1. Abrí una terminal en esta carpeta.
2. Instalá las dependencias:
   ```
   npm install
   ```

## Cómo iniciar el bot

```
npm start
```

Va a aparecer un **código QR en la terminal**. Escaneálo desde tu WhatsApp:
1. Abrí WhatsApp en tu celular
2. Andá a **Configuración > Dispositivos vinculados > Vincular un dispositivo**
3. Escaneá el QR que aparece en la terminal

A los pocos segundos vas a ver:
```
✅ Bot conectado y funcionando.
```

## Editar las respuestas

Todas las preguntas y respuestas están en **`faqs.js`**. Es un archivo simple, podés agregar/editar entradas ahí y volver a iniciar el bot para probarlas.

---

## 🚀 Despliegue en Railway (Variables de Entorno)

Para que el bot funcione 24/7 en producción (Railway), debés configurar las siguientes **Variables de Entorno** (`Variables` en Railway):

| Variable | Descripción |
|----------|-------------|
| `ADMIN_USER` | Usuario para ingresar al panel de administración. **OBLIGATORIO en producción.** |
| `ADMIN_PASS` | Contraseña para ingresar al panel. **OBLIGATORIO en producción.** |
| `AUTH_FOLDER` | Directorio donde guardar la sesión de WhatsApp (ej: `/app/data/auth`). Requiere Volumen. |
| `DB_PATH` | Ubicación de la base de datos (ej: `/app/data/bot.db`). Requiere Volumen. |
| `PHONE_NUMBER` | (Opcional) Tu número con código de país para vincular usando código en vez de QR (ej: `5493834...`). |
| `RESEND_API_KEY` | (Opcional) API Key de Resend para enviar alertas de desconexión por correo. |
| `ALERT_EMAIL_TO` | (Opcional) Correo electrónico que recibirá las alertas (ej: el tuyo personal). |
| `GROQ_API_KEY` | (Opcional) API Key de [Groq](https://console.groq.com) para transcribir notas de voz con Whisper. Sin ella, el bot pide que le escriban. |
| `TZ` | Zona horaria (ej: `America/Argentina/Catamarca`) para que las fechas coincidan localmente. |
| `BACKUP_EMAIL_TO` | (Recomendado) Correo institucional que recibe la copia diaria de la base como adjunto. Requiere `RESEND_API_KEY`. |
| `BACKUP_DIAS` | (Opcional) Cuántos backups diarios conservar. Por defecto `14`. |
| `BACKUP_DIR` | (Opcional) Carpeta de los backups. Por defecto `backups/` junto a la base (dentro del volumen). |
| `BACKUP_DESACTIVADO` | (Opcional) `1` para apagar los backups automáticos. |
| `SMN_INTERVALO_MIN` | (Opcional) Cada cuántos minutos consultar las alertas del SMN. Por defecto `15` (mínimo 10). |
| `SMN_PUNTOS` | (Opcional) Puntos `lat,lon;lat,lon` que representan al municipio. Por defecto, San Isidro (Valle Viejo) y alrededores. |
| `SMN_ZONA_TEXTO` | (Opcional) Texto que se busca en la zona de los avisos de corto plazo. Por defecto `VALLE VIEJO`. |
| `SMN_PROVINCIA` | (Opcional) Provincia de los avisos a corto plazo que se abren. Por defecto `CATAMARCA`. |
| `SMN_DESACTIVADO` | (Opcional) `1` para apagar las alertas meteorológicas. |

### Alertas meteorológicas del SMN
Cada 15 minutos Felipe lee el feed oficial de alertas del SMN (`https://ssl.smn.gob.ar/CAP/AR.php`) y los archivos CAP de cada alerta. Si alguna alerta **amarilla, naranja o roja** (o un aviso a corto plazo) toca **cualquier parte de Catamarca**:
- Al vecino que inicia la conversación le manda un mensaje corto con el nivel, los departamentos alcanzados, si **incluye o no a Valle Viejo**, la vigencia en hora argentina y qué hacer (una vez por conversación).
- El panel muestra un cartel arriba de todo con el color de la alerta, los departamentos y si incluye a Valle Viejo.
- Llega **un correo por alerta nueva** a `ALERT_EMAIL_TO` (requiere `RESEND_API_KEY`); el asunto dice si incluye a Valle Viejo. Las ya avisadas se guardan en `data/clima-avisadas.json` para no repetir tras un reinicio. Si una alerta pasa a incluir a Valle Viejo, se avisa de nuevo.

Las alertas del SMN no traen el nombre del departamento: la zona viene como polígono. Felipe lo cruza con los límites de los 16 departamentos de Catamarca (`catamarca-geo.js`, datos del IGN simplificados) y cuenta un departamento si el polígono cubre al menos el 5 % de su superficie; las zonas de provincias vecinas que solo rozan el borde (0-2 %) no cuentan. Para decir si incluye a Valle Viejo usa además los puntos de `SMN_PUNTOS`. Los avisos a corto plazo sí traen el texto ("CATAMARCA: Capital - Valle Viejo.") y se leen de ahí. El SMN limita a 180 pedidos cada 10 minutos. Felipe se pone un **tope estricto de 90** (la mitad), contando también los reintentos; el registro de pedidos y los archivos ya leídos se guardan en `data/clima-cache.json`, así que ni los reinicios seguidos pueden superarlo. Solo baja los archivos nuevos, abre primero los avisos urgentes de Catamarca y, si el SMN avisa que se llegó al límite, hace una pausa de 15 minutos.

Cada emisión del SMN publica unos 200 archivos nuevos de una vez (uno por zona), más de los que entran en el tope. Los archivos vienen en grupos ("Tormenta_Llanura", "Viento_Patagonia"...) que **no son geográficos** (el grupo "Patagonia" trae zonas de Misiones y del norte). Felipe aprende solo qué grupos traen zonas cerca de Catamarca, los abre primero y deja para el final los que nunca las traen; lo guarda en `data/clima-cache.json`. Si quedan archivos sin leer, vuelve a consultar apenas se libera el cupo (~10 min) y, mientras tanto, mantiene las alertas de la emisión anterior. En la práctica, una emisión nueva se termina de leer en unos 10-20 minutos. El panel muestra "Revisando avisos nuevos del SMN" en vez de "Sin alertas" hasta terminar, y avisa si la última consulta falló.

**Límite:** Felipe solo ve lo que el SMN publica en sus feeds. El 30/11/2026 el mapa de smn.gob.ar pintaba de amarillo el este de Catamarca, Tucumán y La Rioja, pero el feed no traía esas zonas (sus 90 archivos de "Tormenta_Patagonia" eran copia exacta de los de "Tormenta_Llanura"). El 07/12/2026 la web mostraba alertas amarillas y naranjas y `AR.php` estaba **vacío**. La web del SMN usa otra API privada (con clave y protegida por Cloudflare) que no admite consultas automáticas. Para esos casos está la carga manual (ver abajo).

**Feed de avisos a corto plazo:** además de `AR.php`, Felipe lee directamente `https://ssl.smn.gob.ar/feeds/CAP/avisocortoplazo/rss_acpCAP.xml`, que sigue funcionando cuando `AR.php` queda vacío. Si uno de los dos falla, se usa el otro y se conservan los avisos ya leídos. Ojo: esos avisos traen la hora UTC marcada como hora argentina (`00:50-03:00` para un aviso de las 21:50); si un aviso figura emitido en el futuro, Felipe le resta las 3 horas.

### Sección Clima del panel (`/clima`)
- **Cargar alerta:** nivel, fenómeno, desde/hasta, departamentos y fuente (SMN, Defensa Civil o Municipio). Felipe la avisa a los vecinos igual que una del feed, hasta que vence o se da de baja. No manda correo.
- **Ocultar** una alerta del SMN: Felipe deja de avisarla. Se puede volver a mostrar. Si el SMN la reemite con otro horario, aparece de nuevo.
- Se guarda en `data/clima-manual.json` (sobrevive a los reinicios).

### Pronóstico (Open-Meteo)
Cuando un vecino pregunta por el clima ("¿va a llover mañana?", "cómo está el tiempo", "pronóstico"...), Felipe responde el pronóstico de **hoy y los 2 días siguientes** para Valle Viejo y, si hay una alerta, la manda antes. Los datos son de [Open-Meteo](https://open-meteo.com/) (gratis, sin clave, licencia CC BY 4.0; es un pronóstico de modelos, no una alerta oficial). Se consulta cada hora y se guarda en `data/clima-pronostico.json`; si Open-Meteo no responde, se usa el último pronóstico hasta 6 horas. El Resumen y la sección Clima del panel también lo muestran.

| Variable | Descripción |
|---|---|
| `PRONOSTICO_PUNTO` | (Opcional) `lat,lon` del pronóstico. Por defecto `-28.468,-65.722` (San Isidro). |
| `PRONOSTICO_DESACTIVADO` | (Opcional) `1` para no consultar el pronóstico. |

### Backups de la base de datos
El bot genera **una copia por día** de la base (reclamos, estadísticas, usuarios de áreas), comprimida (`bot-AAAA-MM-DD.db.gz`), y conserva los últimos `BACKUP_DIAS`. Si falta la del día (por un reinicio o deploy), la crea al arrancar. Si falla, avisa por correo.

Hay tres capas, usá al menos las dos primeras:
1. **Local (automático):** carpeta `backups/` dentro del volumen. Protege de borrados o errores, pero **no** de perder el volumen.
2. **Fuera del servidor (recomendado):** definí `BACKUP_EMAIL_TO` y la copia del día llega por correo. ⚠️ Contiene DNI y domicilios: usá una casilla institucional con acceso restringido.
3. **Manual:** botón **Backup** del panel principal (o `/api/backup/descargar`, requiere login de admin) para bajar una copia en el momento. Conviene bajar una antes de cada deploy importante.

Además, activá los **backups del volumen en Railway** (Volume → Backups), que cubren también la sesión de WhatsApp.

#### Restaurar un backup
1. Detené el servicio (o desplegá con el volumen sin la base).
2. Descomprimí el archivo: `gunzip bot-AAAA-MM-DD.db.gz` → queda `bot-AAAA-MM-DD.db`.
3. Copialo como `bot.db` en la ruta de `DB_PATH` (ej. `/app/data/bot.db`), reemplazando la actual.
4. Iniciá el servicio y verificá en `/reclamos` que estén los datos.

### Configurar Healthcheck en Railway
Para que Railway sepa que la aplicación está viva y no la reinicie constantemente:
1. Andá a `Settings > Deploy`
2. En **Healthcheck Path**, escribí: `/health`
3. Política de reinicio recomendada: `On Failure`

### Alertas por Correo (Resend)
El bot usa [Resend](https://resend.com) para enviar alertas por correo — es gratuito hasta 3.000 mails/mes y funciona vía HTTP, por lo que no tiene restricciones de red en Railway.
Para configurarlo:
1. Creá una cuenta gratuita en https://resend.com.
2. Andá a **API Keys** y creá una nueva. Copiá la clave (`re_...`).
3. En Railway, agregá las variables `RESEND_API_KEY` (la clave) y `ALERT_EMAIL_TO` (el correo donde querés recibir los avisos).
El bot te avisará si la sesión de WhatsApp se cierra o se desconecta por más de 5 minutos, y también cuando se recupere.

### Volúmenes (Importante)
Agregá un **Volume** en Railway montado en `/app/data`. Allí se guardarán los datos de la base de datos SQLite y la sesión de WhatsApp (`auth/`). Si no configurás un volumen, perderás el historial de chats y tendrás que re-escanear el código QR en cada reinicio o despliegue.
