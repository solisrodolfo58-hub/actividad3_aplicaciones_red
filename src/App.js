// Importamos React y los hooks que vamos a usar: estado (useState), efectos (useEffect),
// memorias calculadas (useMemo) y referencias a elementos del DOM (useRef).
import React, { useEffect, useMemo, useRef, useState } from "react";
import gasolinerias from "./assets/img/gasolineras.png"; // cargamos la imagen para cabecera
// Axios nos facilita hacer peticiones HTTP a la API REST.
import axios from "axios";

// Importamos los estilos globales del componente.
import './App.css'; // Asegúrate de tener un archivo CSS para los estilos

/**
 * Aplicación React de una sola página para consultar precios de carburantes en España
 * Fuente: Servicios REST Carburantes (MITERD)
 *   https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/
 *
 * Capacidades:
 *  - Obtiene geolocalización del usuario (con fallback a entrada manual)
 *  - Descarga listado nacional de estaciones y precios
 *  - Filtro por marca (whitelist/blacklist) y por tipo de carburante
 *  - Cálculo de estación más cercana a tu posición
 *  - Búsqueda de la más barata dentro de un radio (km)
 *  - Indicador de estado ABIERTO (heurístico por “Horario” – detecta 24H y rangos simples)
 *  - Interfaz con usabilidad: búsqueda, ordenación, paginación básica y enlaces a Google Maps
 *
 *  Diseño: TailwindCSS (sin dependencias extra) – limpio y responsivo
 */

// ====================== Utilidades matemáticas ======================

// Función auxiliar: convierte grados a radianes (necesario para Haversine).
const toRad = (deg) => (deg * Math.PI) / 180;

// Fórmula de Haversine: calcula distancia en km entre dos puntos lat/lon.
const haversineKm = (lat1, lon1, lat2, lon2) => {
  const R = 6371; // Radio de la Tierra en km
  const dLat = toRad(lat2 - lat1); // Diferencia de latitudes en radianes
  const dLon = toRad(lon2 - lon1); // Diferencia de longitudes en radianes
  // 'a' es el término intermedio de la fórmula de Haversine
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
  // 'c' es el ángulo central
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  // Distancia final en km
  return R * c;
};

// ====================== Catálogo de campos de combustible ======================

// Lista de campos tal y como vienen nombrados en el JSON del servicio.
// 'key' es el nombre exacto en la respuesta; 'label' es lo que mostramos en UI.
const FUEL_FIELDS = [
  { key: "Precio Gasolina 95 E5", label: "Gasolina 95 E5" },
  { key: "Precio Gasolina 95 E10", label: "Gasolina 95 E10" },
  { key: "Precio Gasolina 98 E5", label: "Gasolina 98 E5" },
  { key: "Precio Gasolina 98 E10", label: "Gasolina 98 E10" },
  { key: "Precio Gasoleo A", label: "Gasóleo A" },
  { key: "Precio Gasoleo B", label: "Gasóleo B" },
  { key: "Precio Gasoleo Premium", label: "Gasóleo Premium" },
  { key: "Precio GLP", label: "GLP" },
  { key: "Precio GNC", label: "GNC" },
  { key: "Precio GNL", label: "GNL" },
  { key: "Precio Hidrogeno", label: "Hidrógeno" },
];

// ====================== Heurística de “abierto ahora” ======================

// Determina si una estación está abierta ahora, leyendo el texto del “Horario”.
// Devuelve: true (abierto), false (cerrado o no comprobable), null (desconocido si no hay horario).
function isOpenNow(horario) {
  if (!horario) return null; // Si no hay horario, lo marcamos como desconocido.
  const h = (horario + "").toUpperCase(); // A mayúsculas para comparar sin errores.
  if (h.includes("24H") || h.includes("24 H")) return true; // Si pone 24H, asumimos abierto.

  // Intento de parseo de formatos típicos de horario como "L-V: 07:00-22:00; S: 08:00-14:00"
  try {
    const now = new Date();               // Fecha/hora actual
    const day = now.getDay();             // Día actual (0=Domingo, 1=Lunes, ..., 6=Sábado)
    const timeStr = now.toTimeString().slice(0, 5); // Hora "HH:MM"

    const blocks = h.split(/;|\n|\|/).map((b) => b.trim()); // Separamos por ';' o saltos de línea o '|'
    const dayMap = { L: 1, M: 2, X: 3, J: 4, V: 5, S: 6, D: 0 }; // Mapeo de inicial a día

    for (const b of blocks) {
      // Buscamos patrones: "L-V: 07:00-22:00", "S: 08:00-14:00", "L-D: 06:00-23:00"
      const m = b.match(/([LMXJVSD])(?:-([LMXJVSD]))?\s*:\s*(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})/);
      if (!m) continue; // Si no coincide el patrón, pasamos al siguiente bloque.
      const [, d1, d2, from, to] = m; // Extraemos día inicial, día final (opcional), hora desde y hora hasta.
      const startDay = dayMap[d1];        // Día de inicio del rango
      const endDay = d2 ? dayMap[d2] : startDay; // Día de fin (si no hay, es el mismo)
      // Comprobamos si hoy está dentro del rango de días (considerando cruces de domingo).
      const inDayRange = startDay <= endDay
        ? day >= startDay && day <= endDay
        : day >= startDay || day <= endDay; // Rango cruzando domingo
      if (!inDayRange) continue; // Si hoy no está en el rango, pasamos.
      // Si estamos dentro del rango de horas, devolvemos true.
      if (from <= timeStr && timeStr <= to) return true;
    }
  } catch (_) {
    // Si algo falla al parsear, no hacemos nada (caeremos al return false).
  }
  // Si no pudimos confirmar que está abierto, devolvemos false por defecto.
  return false;
}

// ====================== Componentes UI reutilizables ======================

// Chip simple para mostrar pequeñas etiquetas (distancia, combustible, etc.).
function Chip({ children }) {
  return (
    <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs text-gray-700 border-gray-300 bg-white">
      {children}
    </span>
  );
}

// Section: contenedor visual (tarjeta) con título y contenido.
function Section({ title, right, children }) {
  return (
    <section className="mb-6 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
      {/* Cabecera de la sección con el título y un hueco a la derecha para estatus o contadores */}
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-lg font-semibold">{title}</h2>
        {right}
      </div>
      {/* Contenido arbitrario de la sección */}
      {children}
    </section>
  );
}

// ====================== Componente principal ======================

export default function App() {
  // ----------------- Estado base (datos y estado de red) -----------------
  const [all, setAll] = useState([]);        // Aquí guardamos TODAS las estaciones descargadas.
  const [loading, setLoading] = useState(false); // Indicador de carga.
  const [error, setError] = useState("");        // Mensaje de error de red si ocurre.

  // ----------------- Posición del usuario -----------------
  const [lat, setLat] = useState(40.4168);   // Latitud inicial (Madrid centro por defecto).
  const [lon, setLon] = useState(-3.7038);   // Longitud inicial (Madrid centro por defecto).

  // ----------------- Filtros -----------------
  const [fuelKey, setFuelKey] = useState("Precio Gasolina 95 E5"); // Combustible seleccionado.
  const [radiusKm, setRadiusKm] = useState(10);                    // Radio de búsqueda en km.
  const [mode, setMode] = useState("whitelist"); // Modo de filtro por marca: 'whitelist' o 'blacklist'.
  const [brands, setBrands] = useState([]);     // Tu lista de marcas (chips) para incluir/excluir.
  const brandInputRef = useRef(null);           // Referencia al <select> de marcas para leer su valor.

  // ----------------- Paginación -----------------
  const [page, setPage] = useState(1);         // Página actual del listado.
  const pageSize = 10;                          // Elementos por página.

  // ====================== Descarga de datos (API) ======================
  useEffect(() => {
    // Función asíncrona que llama a la API y normaliza los datos.
    const fetchData = async () => {
      setLoading(true);   // Activamos el indicador de carga.
      setError("");       // Limpiamos errores previos.
      try {
        // Endpoint oficial que devuelve TODAS las estaciones de servicio terrestres.
        const url =
          "https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/";
        // Hacemos GET y pedimos respuesta como JSON.
        const { data } = await axios.get(url, { responseType: "json" });

        // La lista viene en data.ListaEESSPrecio. Mapeamos cada registro a nuestro formato interno.
        const items = (data?.ListaEESSPrecio || []).map((raw, idx) => {
          // El servicio usa coma decimal, la convertimos a punto y luego a número.
          const lat = parseFloat((raw["Latitud"] || "").replace(",", "."));
          const lon = parseFloat((raw["Longitud (WGS84)"] || "").replace(",", "."));
          return {
            id: `${raw["IDEESS"] || idx}`,                                     // ID único (del servicio o el índice como reserva).
            brand: raw["Rótulo"]?.trim() || "",                                 // Marca (p. ej. REPSOL).
            address: `${raw["Dirección"] || ""} ${raw["Localidad"] || ""}`.trim(), // Dirección legible.
            municipio: raw["Municipio"] || "",                                  // Municipio.
            provincia: raw["Provincia"] || "",                                  // Provincia.
            horario: raw["Horario"] || "",                                      // Cadena de horario (para heurística de abierto).
            lat,                                                                // Latitud como número.
            lon,                                                                // Longitud como número.
            raw,                                                                // Guardamos el registro completo para acceder a precios por clave.
          };
        });
        setAll(items); // Guardamos todas las estaciones en estado.
      } catch (e) {
        // Si algo falla, mostramos un mensaje de error.
        setError("No se pudieron obtener los datos de estaciones. Intenta de nuevo.");
      } finally {
        setLoading(false); // En cualquier caso, apagamos el indicador de carga.
      }
    };
    fetchData(); // Ejecutamos la descarga una vez al montar el componente.
  }, []); // [] asegura que solo se ejecute una vez al montar.

  // ====================== Universo de marcas (para el selector) ======================
  const brandUniverse = useMemo(() => {
    // Extraemos todas las marcas de 'all', filtramos vacías y las dejamos únicas y ordenadas.
    const set = new Set(all.map((x) => x.brand).filter(Boolean));
    return Array.from(set).sort();
  }, [all]); // Se recalcula cuando cambia 'all'.

  // ====================== Enriquecemos con distancia y precio ======================
  const enriched = useMemo(() => {
    // Por cada estación, calculamos la distancia a la ubicación actual y
    // convertimos el precio del combustible seleccionado a número (si existe).
    return all.map((st) => {
      const distanceKm = haversineKm(lat, lon, st.lat, st.lon); // Distancia a la estación.
      const priceRaw = st.raw?.[fuelKey];                       // Precio en texto (con coma).
      const price = priceRaw ? parseFloat((priceRaw + "").replace(",", ".")) : NaN; // A número.
      return { ...st, distanceKm, price }; // Devolvemos el objeto extendido.
    });
  }, [all, lat, lon, fuelKey]); // Se recalcula si cambian datos, posición o tipo de combustible.

  // ====================== Filtro por marcas (whitelist/blacklist) ======================
  const filteredByBrand = useMemo(() => {
    if (!brands.length) return enriched;        // Si no hay marcas seleccionadas, no filtramos.
    const set = new Set(brands);                // Convertimos la lista en Set para buscar más rápido.
    // Si modo es 'whitelist', nos quedamos con las estaciones cuya marca esté en 'brands'.
    // Si modo es 'blacklist', quitamos las estaciones con marca en 'brands'.
    return enriched.filter((s) => (mode === "whitelist" ? set.has(s.brand) : !set.has(s.brand)));
  }, [enriched, brands, mode]); // Se recalcula si cambian la lista enriquecida, marcas o modo.

  // ====================== Filtro por radio (km) ======================
  const withinRadius = useMemo(
    () => filteredByBrand.filter((s) => s.distanceKm <= radiusKm), // Solo estaciones dentro del radio.
    [filteredByBrand, radiusKm] // Se recalcula si cambian marcas/ubicación o el radio.
  );

  // ====================== Cálculos: más cercana y más barata ======================
  const nearest = useMemo(() => {
    // Ordenamos por distancia y tomamos la primera (si existe).
    return enriched.slice().sort((a, b) => a.distanceKm - b.distanceKm)[0] || null;
  }, [enriched]);

  const cheapestInRadius = useMemo(() => {
    // Filtramos las que tienen precio válido y están dentro del radio,
    // ordenamos por precio ascendente y devolvemos la primera (si existe).
    const candidates = withinRadius.filter((s) => Number.isFinite(s.price));
    return candidates.slice().sort((a, b) => a.price - b.price)[0] || null;
  }, [withinRadius]);

  // ====================== Orden y paginación ======================
  const [sortBy, setSortBy] = useState("price"); // Criterio de orden: 'price', 'distance' o 'brand'.

  const sorted = useMemo(() => {
    // Clonamos el array para no mutar el original y ordenamos según sortBy.
    const arr = withinRadius.slice();
    if (sortBy === "distance") arr.sort((a, b) => a.distanceKm - b.distanceKm);
    else if (sortBy === "brand") arr.sort((a, b) => a.brand.localeCompare(b.brand));
    else arr.sort((a, b) => (a.price || Infinity) - (b.price || Infinity)); // Por defecto: precio.
    return arr;
  }, [withinRadius, sortBy]);

  // Número total de páginas según pageSize.
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  // Los elementos que aparecen en la página actual.
  const pageItems = sorted.slice((page - 1) * pageSize, page * pageSize);

  // ====================== Handlers (acciones de UI) ======================

  // Obtiene la ubicación del usuario usando la API del navegador.
  const detectMyLocation = () => {
    if (!navigator.geolocation) {
      alert("La geolocalización no está disponible en este navegador.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        // Si tenemos permiso, actualizamos latitud/longitud con las coordenadas reales.
        setLat(pos.coords.latitude);
        setLon(pos.coords.longitude);
      },
      (err) => {
        // Si hay error (sin permiso, timeout, etc.), mostramos un mensaje.
        alert("No fue posible obtener tu ubicación: " + err.message);
      },
      { enableHighAccuracy: true, timeout: 10000 } // Pedimos mayor precisión y un timeout.
    );
  };

  // Añade la marca seleccionada en el <select> a la lista 'brands' (evita duplicados).
  const addBrand = () => {
    const v = brandInputRef.current?.value?.trim();
    if (!v) return; // Si no hay valor, no hacemos nada.
    setBrands((prev) => (prev.includes(v) ? prev : [...prev, v])); // Si ya existe no la duplica.
    if (brandInputRef.current) brandInputRef.current.value = "";   // Limpiamos el select.
  };

  // Elimina una marca de la lista 'brands' al pulsar en su chip.
  const removeBrand = (b) => setBrands((prev) => prev.filter((x) => x !== b));

  // ====================== Render (UI) ======================
  return (
    <div className="min-h-screen bg-gray-50 p-4" >
      {/* Cabecera de la aplicación */}
      <header className="mx-auto mb-6 max-w-6xl" >
        <h1 style={{ textDecoration: "underline" }}>👉Gasolineras España · Consulta rápida👈 </h1>

        
        <img src={gasolinerias} />*imagen obtenida de google *imagen solo demostrativa, puede que algunas gasolineras no esten listadas. {/* Imagen de cabecera */}
        <p className="text-sm text-gray-600">
          Datos abiertos del Ministerio para la Transformación Digital y Función Pública (API REST).
        </p>
      
      </header>

      {/* Layout principal: panel de entrada (izq) + resultados (der) */}
      <main className="mx-auto grid max-w-6xl gap-6 md:grid-cols-3">
        {/* ====================== Panel de entrada ====================== */}
        <div className="md:col-span-1">
             <Section title="Tu ubicación📍">
            {/* Inputs de latitud y longitud (entrada manual) */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-gray-600">Latitud   </label>
                <input
                  type="number"              // Tipo numérico para poder usar decimales
                  step="any"                 // Permite cualquier decimal
                  value={lat}                // Valor ligado al estado 'lat'
                  onChange={(e) => setLat(parseFloat(e.target.value))} // Actualiza 'lat'
                  className="w-full rounded-xl border border-gray-300 p-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-gray-600">Longitud  </label>
                <input
                  type="number"
                  step="any"
                  value={lon}                // Valor ligado al estado 'lon'
                  onChange={(e) => setLon(parseFloat(e.target.value))} // Actualiza 'lon'
                  className="w-full rounded-xl border border-gray-300 p-2"
                />
              </div>
            </div>
            {/* Botón para pedir geolocalización al navegador */}
            <button
              onClick={detectMyLocation}     // Al hacer click, intenta obtener tu ubicación real
              className="mt-3 w-full rounded-xl bg-blue-600 p-2 text-white hover:bg-blue-700"
            >
              Usar mi ubicación 🛰️
            </button>
          </Section>

          {/* Sección para elegir tipo de combustible y radio de búsqueda */}
          <Section title="Combustible y radio ⛽">
            <div className="mb-3">
              
              <label className="mb-1 block text-xs text-gray-600">Tipo de combustible 🛢️</label>  
              <select
                value={fuelKey}               // Opción seleccionada
                onChange={(e) => setFuelKey(e.target.value)} // Cambia el campo de precio a consultar
                className="w-full rounded-xl border border-gray-300 p-2"
              >
                {/* Listamos todos los combustibles declarados arriba */}
                {FUEL_FIELDS.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-gray-600">Radio de búsqueda (km)🌐 </label>
              <input
                type="number"
                min={1}
                value={radiusKm}               // Radio actual
                onChange={(e) => setRadiusKm(Math.max(1, parseInt(e.target.value || "0", 10)))} // Limita mínimo a 1
                className="w-full rounded-xl border border-gray-300 p-2"
              />
            </div>
          </Section>

          {/* Sección de filtro por marcas: lista blanca/negra */}
          <Section title="Marcas (lista blanca/negra) 🧾">
            {/* Selector de marca + botón Añadir */}
            <div className="mb-2 flex items-center gap-2">
              <select ref={brandInputRef} className="flex-1 rounded-xl border border-gray-300 p-2">
                <option value="">— seleccionar marca —</option>
                {/* Opciones de marca únicas de todo el dataset */}
                {brandUniverse.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
              <button onClick={addBrand} className="rounded-xl bg-gray-800 px-3 py-2 text-white">
                Añadir
              </button>
            </div>
            {/* Botones para elegir modo: whitelist (incluir) o blacklist (excluir) */}
            <div className="mb-3 flex gap-2">
              <button
                onClick={() => setMode("whitelist")} // Cambia el modo a 'whitelist'
                className={
                  "rounded-xl px-3 py-1 " +
                  (mode === "whitelist" ? "bg-emerald-600 text-white" : "bg-gray-200 text-gray-700")
                }
              >
                Lista blanca 🏷️
              </button>
              <button
                onClick={() => setMode("blacklist")} // Cambia el modo a 'blacklist'
                className={
                  "rounded-xl px-3 py-1 " +
                  (mode === "blacklist" ? "bg-rose-600 text-white" : "bg-gray-200 text-gray-700")
                }
              >
                Lista negra 🔥
              </button>
            </div>
            {/* Chips de marcas añadidas; al clicar, se eliminan */}
            <div className="flex flex-wrap gap-2">
              {brands.map((b) => (
                <button key={b} onClick={() => removeBrand(b)} className="group">
                  <Chip>
                    {b}
                    <span className="ml-1 text-gray-400 group-hover:text-gray-700">×</span>
                  </Chip>
                </button>
              ))}
            </div>
          </Section>

          {/* Sección de orden y paginación */}
          <Section title="Orden y paginación 📄">
            <div className="mb-2">
              <label className="mb-1 block text-xs text-gray-600">Ordenar por </label>
              <select
                value={sortBy}                           // Criterio de orden actual
                onChange={(e) => setSortBy(e.target.value)} // Cambiamos el orden
                className="w-full rounded-xl border border-gray-300 p-2"
              >
                <option value="price">Precio</option>
                <option value="distance">Distancia</option>
                <option value="brand">Marca</option>
              </select>
            </div>
            {/* Controles de paginación: anterior / siguiente */}
            <div className="flex items-center justify-between">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))} // No bajar de la página 1
                className="rounded-xl border border-gray-300 px-3 py-1"
              >
                Anterior
              </button>
              <span className="text-sm text-gray-600">
                Página {page} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))} // No pasar del total
                className="rounded-xl border border-gray-300 px-3 py-1"
              >
                Siguiente
              </button>
            </div>
          </Section>
        </div>

        {/* ====================== Panel de resultados ====================== */}
        <div className="md:col-span-2">
              
          <Section
            title="Resumen 📊"
            right={
              // A la derecha del título mostramos estado de carga / error / total de estaciones descargadas.
              loading ? (
                <span className="text-sm text-gray-500">Cargando datos…🧭</span>
              ) : error ? (
                <span className="text-sm text-red-600">{error}</span>
              ) : (
                <span className="text-sm text-gray-500">{all.length} estaciones</span>
              )
            }
          >
            {/* Dos tarjetas de resumen: más cercana y más barata en el radio */}
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-xl border border-gray-200 p-3">
                <div className="mb-1 text-xs text-gray-500">Más cercana</div>
                {/* Si existe alguna estación, mostramos la más cercana; si no, texto informativo */}
                {nearest ? (
                  <ResultCard item={nearest} fuelKey={fuelKey} />
                ) : (
                  <div className="text-sm text-gray-600">Sin datos. ⚠️</div>
                )}
              </div>
              <div className="rounded-xl border border-gray-200 p-3">
                <div className="mb-1 text-xs text-gray-500">Más barata en {radiusKm} km 📉</div>
                {/* Si hay precios válidos en el radio, mostramos la más barata; si no, aviso */}
                {cheapestInRadius ? (
                  <ResultCard item={cheapestInRadius} fuelKey={fuelKey} />
                ) : (
                  <div className="text-sm text-gray-600">No hay precios válidos en el radio indicado. ⚠️</div>
                )}
              </div>
            </div>
          </Section>

          {/* Listado principal de resultados (dentro del radio), con paginación */}
          <Section title={`Estaciones en ${radiusKm} km 🗺️(${sorted.length}), leyenda 🟢 Abierto  🔴 Cerrado  🟡 Desconocido`}>
            {pageItems.length === 0 ? (
              <div className="text-sm text-gray-600">Ajusta tus filtros para ver resultados.</div>
            ) : (
              <ul className="space-y-3">
                {pageItems.map((it) => (
                  <li key={it.id}>
                    {/* Cada estación se muestra en una tarjeta compacta */}
                    <ResultCard item={it} fuelKey={fuelKey} compact />
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </main>

      {/* Nota al pie sobre la heurística de abierto/cerrado */}
      <footer className="mx-auto mt-8 max-w-6xl text-xs text-gray-500">
        <p>
          * El estado "abierto" se estima de forma heurística a partir del texto del horario. Para confirmación
          consulta el enlace a Google Maps o el horario oficial de la estación.
        </p>
      </footer>
    </div>
  );
}

// ====================== Tarjeta de estación (componente) ======================

function ResultCard({ item, fuelKey, compact = false }) {
  // Obtenemos el precio como texto tal cual viene en el JSON (para mostrar).
  const priceStr = item.raw?.[fuelKey] || "—";
  // Calculamos el estado abierto/cerrado/indeterminado.
  const open = isOpenNow(item.horario);
  // Etiqueta de estado legible para el usuario.
  const statusLabel = open === null ? "desconocido 🟡" : open ? "abierto 🟢" : "cerrado 🔴";
  // Clases de color para el badge según el estado.
  const statusColor = open === null ? "bg-gray-200 text-gray-700" : open ? "bg-emerald-600 text-white" : "bg-rose-600 text-white";

  return (
    <div className="grid grid-cols-1 gap-2 rounded-xl border border-gray-200 p-3 shadow-sm md:grid-cols-6">
      {/* Columna izquierda: datos de descripción */}
      <div className="md:col-span-4">
        <div className="flex items-center gap-2">
          <h3 className="text-base font-semibold">
            {item.brand || "(Sin marca)"} {/* Marca o valor por defecto */}
          </h3>
          {/* Badge de estado abierto/cerrado/desconocido */}
          <span className={`rounded-full px-2 py-0.5 text-[10px] ${statusColor}`}>{statusLabel}</span>
        </div>
        {/* Dirección completa */}
        <div className="text-sm text-gray-600">{item.address} · {item.municipio} ({item.provincia})</div>
        {/* Horario (si no es compacta) */}
        {!compact && (
          <div className="mt-1 text-xs text-gray-500">Horario: {item.horario || "—"}</div>
        )}
        {/* Chips informativos: distancia y combustible seleccionado */}
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-600">
          <Chip>Distancia: {item.distanceKm.toFixed(2)} km</Chip>
          <Chip>Combustible: {FUEL_FIELDS.find((f) => f.key === fuelKey)?.label}</Chip>
        </div>
      </div>

      {/* Columna derecha: precio y acciones */}
      <div className="md:col-span-2 flex flex-col items-end justify-between">
        {/* Precio en grande */}
        <div className="text-right">
          <div className="text-xs text-gray-500">Precio</div>
          <div className="text-xl font-bold">{priceStr} €</div>
        </div>
        {/* Enlaces a Google Maps */}
        <div className="mt-2 flex items-center gap-2">
          <a
            href={`https://www.google.com/maps?q=${item.lat},${item.lon}`} // Abre ubicación en Google Maps
            target="_blank"
            rel="noreferrer"
            className="rounded-xl border border-gray-300 px-3 py-1 text-sm hover:bg-gray-50"
          >
            Ver mapa
          </a>
          <a
            href={`https://www.google.com/maps/dir/?api=1&destination=${item.lat},${item.lon}`} // Abre ruta hacia la estación
            target="_blank"
            rel="noreferrer"
            className="rounded-xl bg-blue-600 px-3 py-1 text-sm text-white hover:bg-blue-700"
          >
            Cómo llegar
          </a>
        </div>
      </div>
    </div>
  );
}