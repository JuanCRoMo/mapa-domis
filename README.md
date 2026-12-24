# Mapa Domis

Web app instalable (PWA) para ver en el mapa los pedidos de domicilios en Medellín.

- Compartes una captura de la lista de pedidos (o pegas el texto) y la app lee las direcciones de recogida y entrega.
- Las ubica con el mapa oficial de direcciones de la Alcaldía de Medellín (MapGIS, capa VC_Direccion) y, si no las encuentra, con OpenStreetMap.
- Muestra tu ubicación en vivo, distancias, pago por km y si hay loma (alturas de Open-Meteo), con botón para abrir la ruta en Google Maps.

Todo corre en el celular: la lectura de la captura usa tesseract.js en el navegador.
