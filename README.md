# Centro de operaciones

Mapa situacional en vivo, en español y pensado para el móvil. La vista inicial es Nueva York (40.71, −74.00, zoom 11). Las capas que pueden trabajar en cualquier lugar lo hacen: aviones, barcos regionales, OpenStreetMap, imagen NASA, lluvia, sismos y aire. El resto dice con claridad cuándo solo cubre Nueva York o hace falta una clave.

Solo datos públicos. No identifica personas, no lee matrículas y no retransmite audio.

## Capturas

Aeronaves sobre Nueva York. Si OpenSky no responde, el mapa lo dice y usa ADS-B comunitario.

![Aeronaves sobre Nueva York](docs/screenshots/nyc-aeronaves.png)

Ficha de un vuelo: indicativo, ICAO24, altitud, velocidad y rumbo.

![Ficha de un vuelo](docs/screenshots/nyc-detalle.png)

Cámara de NYC DOT en Central Park West. La foto se refresca sola.

![Cámara de tráfico en Manhattan](docs/screenshots/nyc-camara.png)

Denuncias de la NYPD agrupadas. No se muestran edad, sexo ni raza.

![Denuncias de la NYPD](docs/screenshots/nyc-nypd.png)

Metro, LIRR y Metro-North. El metro va a la próxima parada; LIRR y Metro-North traen GPS.

![Trenes de la MTA](docs/screenshots/nyc-mta.png)

VIIRS de NASA GIBS. Es un compuesto diario, no una foto en directo.

![Imagen NASA](docs/screenshots/nyc-nasa.png)

Lluvia de RainViewer.

![Radar de lluvia](docs/screenshots/nyc-lluvia.png)

ISS con la traza de ±45 minutos. El grupo «military» es el catálogo público de CelesTrak.

![ISS y su traza](docs/screenshots/iss.png)

Cámaras de TfL y lectores de matrículas de OSM en Londres. Solo la ubicación del poste.

![Londres: cámaras y ALPR](docs/screenshots/londres.png)

Barcos de Digitraffic en Helsinki. Sin clave de AIS, Nueva York no tiene barcos.

![Barcos en Helsinki](docs/screenshots/helsinki-barcos.png)

Sismos del USGS.

![Sismos del USGS](docs/screenshots/sismo.png)

En el teléfono la ficha baja y el botón Capas abre la lista.

![Móvil, ficha de un vuelo](docs/screenshots/movil-detalle.png)

![Móvil, lista de capas](docs/screenshots/movil-capas.png)

## Arranque en local

Hace falta Node 20 o superior.

```bash
npm install
npm run dev
```

Abre http://localhost:5173. La API escucha en el puerto 8787 y Vite le reenvía `/api`, incluido el websocket de AIS.

```bash
npm test
npm run typecheck
npm run build
npm start
```

`npm start` sirve el cliente ya construido y la API en el puerto 8080, o en `PORT` si lo defines.

## Docker

```bash
docker build -t centro-operaciones .
docker run --rm -p 8080:8080 \
  -e NASA_FIRMS_MAP_KEY=tu_clave \
  centro-operaciones
```

Las claves también se pueden guardar desde Ajustes. Quedan en `data/settings.json` (no se sube a git). Si existe la variable de entorno, manda ella.

## Despliegue

El `Dockerfile` vale en Render, Fly.io o cualquier sitio que ejecute un contenedor. El proceso escucha en `0.0.0.0` y en el puerto de `PORT` (8080 si no está definido). Pasa las claves como variables de entorno. No hace falta una base de datos.

En Render, `render.yaml` define un servicio web Docker del plan gratuito. En el panel: New → Blueprint, conecta este repositorio y confirma. Render asigna `PORT` y comprueba `/api/health`. El servicio gratuito se duerme tras 15 minutos sin tráfico.

En Fly:

```bash
fly launch --no-deploy
fly secrets set NASA_FIRMS_MAP_KEY=... MTA_BUS_API_KEY=...
fly deploy
```

## Capas y fuentes

| Capa | Fuente | Ámbito | Clave |
| --- | --- | --- | --- |
| Aeronaves | OpenSky `/api/states/all`. Si no responde o limita, adsb.fi y luego adsb.lol | Vista actual | No |
| Barcos | Digitraffic (Finlandia) y Kystverket (Noruega). El resto, aisstream.io por websocket | Regional sin clave; mundial con clave | `AISSTREAM_API_KEY` |
| Satélites | CelesTrak TLE (`GROUP` + `FORMAT=tle`) y satellite.js. Grupos `stations`, `starlink`, `military` | Mundial | No |
| Cámaras | NYC DOT, TfL JamCam, Caltrans (hasta 3 distritos) | Nueva York, Londres, California | No |
| ALPR, vigilancia, semáforos, stop, señales, radares de tráfico | OpenStreetMap vía Overpass | Mundial, con zoom mínimo | No |
| Densidad | Cámaras de OSM y oficiales, dentro de distritos comunitarios de Nueva York o condados de EE. UU. | La vista | No |
| Etiqueta facial | OSM `surveillance:type=AFR` y `surveillance:facial_recognition` | Mundial, pocos puntos | No |
| Imagen | NASA GIBS: VIIRS color, MODIS infrarrojo, GOES-East | Mundial; GOES es América | No |
| Focos térmicos | NASA FIRMS VIIRS NOAA-20 | La vista | `NASA_FIRMS_MAP_KEY` |
| Lluvia | RainViewer | Mundial | No |
| Sismos | USGS, 2.5 del día y 4.5 de la semana | Mundial | No |
| Aire | Open-Meteo. Con clave, estaciones OpenAQ | Mundial | `OPENAQ_API_KEY` opcional |
| Denuncias y arrestos | NYC Open Data `5uac-w243` y `uip8-fykc` | Ciudad de Nueva York | No |
| Cortes | NYC DOT `i6b5-j7bu` y `478a-yykk`. Incidentes de carretera con 511NY | Nueva York | `NY511_API_KEY` para el estado |
| Metro y trenes | MTA GTFS-RT, sin clave. Estáticos de metro, LIRR y Metro-North | Área de Nueva York | No |
| Buses | MTA Bus Time SIRI | Ciudad de Nueva York | `MTA_BUS_API_KEY` |
| Waze | Solo la URL https de un feed de partner | La que cubra el feed | `WAZE_FEED_URL` |
| Radio | Enlaces a Broadcastify por estado (FIPS) | Estados Unidos | No |
| Lugares | Nominatim | Mundial | No |

El mapa base es el lienzo gris oscuro de Esri (World Dark Gray), con datos de fondo de OpenStreetMap.

## Claves

En Ajustes, o como variables de entorno. La variable gana sobre el archivo.

| Variable | Para qué | Dónde se pide |
| --- | --- | --- |
| `AISSTREAM_API_KEY` | Barcos fuera de Finlandia y Noruega | https://aisstream.io |
| `NASA_FIRMS_MAP_KEY` | Focos térmicos | https://firms.modaps.eosdis.nasa.gov/api/area/ |
| `NY511_API_KEY` | Incidentes de 511NY | https://511ny.org |
| `MTA_BUS_API_KEY` | Posición de buses | https://bt.mta.info/wiki/Developers/Index |
| `OPENAQ_API_KEY` | Estaciones de aire. Sin ella se usa Open-Meteo | https://docs.openaq.org/ |
| `WAZE_FEED_URL` | URL https del feed que te entregue Waze for Cities | El acuerdo con Waze |

Hay una plantilla en `.env.example`.

aisstream.io cierra el 31 de diciembre de 2026 y ya no crea claves. Una clave vieja sigue sirviendo hasta entonces. Sin clave, el mapa enseña los barcos abiertos de Finlandia (Digitraffic, CC BY 4.0) y Noruega (Kystverket, NLOD).

## Límites

- OpenSky anónimo: unas 400 consultas al día, el área cuenta más si pasa de 25 grados cuadrados, y la resolución es de unos 10 s. Esta app recorta la vista, espera al menos 10 s entre consultas y cachea 12 s. Desde algunas redes OpenSky no completa el TLS: a los 7 s se marca como caído unos 90 s y se usa adsb.fi. La ficha dice la fuente de verdad. adsb.lol es el último recurso.
- Overpass se cachea unos 20 minutos y la consulta se agrupa en celdas de 0,02°. El orden es el servidor francés, luego overpass-api.de, y kumi solo si los otros fallan. Semáforos y stop piden zoom 15; las otras señales, zoom 16.
- Nominatim va por el servidor, una petición cada 1,1 s, con User-Agent propio y caché de un día.
- NYPD: zoom 11 o más, como mucho 120 días y 2000 filas. El archivo del año en curso se publica con retraso (en diciembre de 2026 los datos llegaban hasta finales de septiembre). Por eso el rango inicial son 120 días.
- Starlink: solo los que caen en la vista, como mucho 400.
- Cámaras de Caltrans: como mucho 3 distritos a la vez.
- La densidad puede contar dos veces una cámara que esté en OSM y en un feed oficial.
- Los sismos pequeños solo entran si están en el feed de 2,5 del último día. El de 4,5 cubre una semana.

## Lo que esta app no hace

- No reconoce caras ni sigue a nadie. La capa facial solo dibuja postes que alguien etiquetó en OSM.
- No lee matrículas. No usa los datasets de multas de Nueva York: traen identificadores de placa y no hace falta un inventario de ubicaciones que NYC Open Data no publica. Los radares salen de OSM (`highway=speed_camera` y `enforcement`).
- No retransmite ni incrusta la radio. Broadcastify se abre en su página. El `stid` es el FIPS del estado, no un condado adivinado.
- No hay capa de rayos. Blitzortung solo permite uso personal y prohíbe redistribuir los datos.
- No llama a endpoints no oficiales de Waze. Si no pegas un feed de partner, la capa lo explica.
- Las denuncias y los arrestos salen sin edad, sexo ni raza. Esos campos existen en el origen y aquí se descartan.

## Atribución

OpenSky Network, adsb.fi, adsb.lol, Digitraffic, Kystverket, CelesTrak, NYC DOT, TfL, Caltrans, OpenStreetMap y sus colaboradores, NASA GIBS, NASA FIRMS, NOAA, RainViewer, USGS, Open-Meteo, OpenAQ, NYC Open Data, MTA, 511NY, Broadcastify y Esri. El uso de Nominatim y de los teselas de OSM debe seguir sus políticas de uso.
