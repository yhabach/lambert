/* geo.js : tous les calculs, sans rien d'affiché à l'écran.
 * Ce fichier tourne à l'identique dans l'iPhone et dans les tests (Node.js).
 *
 * Chaîne de calcul :
 *   GPS (WGS84) -> coordonnées cartésiennes -> décalage vers Merchich
 *   -> latitude/longitude sur l'ellipsoïde Clarke 1880 IGN -> Lambert X, Y
 */
(function (racine) {
  "use strict";
  const RAD = Math.PI / 180;

  /* ---------- 1. Constantes géodésiques ---------- */

  const WGS84 = { a: 6378137, f: 1 / 298.257223563 };
  const CLARKE = { a: 6378249.2, f: 1 / 293.466021293627 }; // Clarke 1880 (IGN)
  for (const e of [WGS84, CLARKE]) e.e2 = e.f * (2 - e.f);

  // Transformation EPSG:1166, publiée dans le sens Merchich -> WGS84 :
  // on AJOUTE (31, 146, 47) pour aller vers WGS84, on les RETRANCHE pour en venir.
  const DECALAGE = { x: 31, y: 146, z: 47 };
  const PRECISION_DATUM = 7; // mètres, précision annoncée par le registre EPSG
  const DATUM_LAT_MIN = 27.66; // au sud, EPSG:1166 est appliquée hors de son domaine publié

  // Paramètres et emprises du registre EPSG (lat0 = 37, 33, 29, 25 grades ; lon0 = -6 grades)
  const ZONES = {
    26191: { nom: "Nord Maroc", lat0: 33.3, lon0: -5.4, k0: 0.999625769, x0: 500000, y0: 300000,
             s: 31.5, n: 35.97, o: -9.85, e: -1.01 },
    26192: { nom: "Sud Maroc", lat0: 29.7, lon0: -5.4, k0: 0.999615596, x0: 500000, y0: 300000,
             s: 27.66, n: 31.5, o: -13.24, e: -3.59 },
    26194: { nom: "Sahara Nord", lat0: 26.1, lon0: -5.4, k0: 0.999616304, x0: 1200000, y0: 400000,
             s: 24.3, n: 27.67, o: -15.42, e: -8.66 },
    26195: { nom: "Sahara Sud", lat0: 22.5, lon0: -5.4, k0: 0.999616437, x0: 1500000, y0: 400000,
             s: 20.71, n: 24.3, o: -17.16, e: -12 },
  };

  /* ---------- 2. Conversion WGS84 -> Merchich -> Lambert ---------- */

  function wgs84VersMerchich(lat, lon) {
    // Hauteur prise à 0, comme la méthode EPSG 9603 (transformation à 2 dimensions).
    const p = lat * RAD, l = lon * RAD, sp = Math.sin(p);
    const N = WGS84.a / Math.sqrt(1 - WGS84.e2 * sp * sp);
    const X = N * Math.cos(p) * Math.cos(l) - DECALAGE.x;
    const Y = N * Math.cos(p) * Math.sin(l) - DECALAGE.y;
    const Z = N * (1 - WGS84.e2) * sp - DECALAGE.z;
    const r = Math.hypot(X, Y), e2 = CLARKE.e2;
    let phi = Math.atan2(Z, r * (1 - e2));
    for (let i = 0; i < 12; i++) {
      const s = Math.sin(phi);
      const Nc = CLARKE.a / Math.sqrt(1 - e2 * s * s);
      const suivant = Math.atan2(Z + e2 * Nc * s, r);
      const fini = Math.abs(suivant - phi) < 1e-14;
      phi = suivant;
      if (fini) break;
    }
    return { lat: phi / RAD, lon: Math.atan2(Y, X) / RAD };
  }

  function tLambert(phi) {
    const e = Math.sqrt(CLARKE.e2), es = e * Math.sin(phi);
    return Math.tan(Math.PI / 4 - phi / 2) / Math.pow((1 - es) / (1 + es), e / 2);
  }

  // Lambert conique conforme à un parallèle (méthode EPSG 9801).
  function merchichVersLambert(lat, lon, code) {
    const z = ZONES[code], p0 = z.lat0 * RAD, n = Math.sin(p0);
    const m0 = Math.cos(p0) / Math.sqrt(1 - CLARKE.e2 * n * n);
    const r0 = (CLARKE.a * z.k0 * m0) / n;
    const r = r0 * Math.pow(tLambert(lat * RAD) / tLambert(p0), n);
    const theta = n * (lon - z.lon0) * RAD;
    return {
      x: z.x0 + r * Math.sin(theta),
      y: z.y0 + r0 - r * Math.cos(theta),
      // Convergence : angle du nord géographique vers le nord Lambert, positif vers l'est.
      convergence: theta / RAD,
    };
  }

  function valide(lat, lon) {
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 89 && Math.abs(lon) <= 360;
  }

  function versLambert(lat, lon, code) {
    if (!valide(lat, lon) || !ZONES[code]) return null;
    const m = wgs84VersMerchich(lat, lon);
    return merchichVersLambert(m.lat, m.lon, code);
  }

  // Zone conseillée selon la latitude ; null hors du domaine couvert.
  function zoneConseillee(lat, lon) {
    if (!valide(lat, lon) || lat < 20.71 || lat > 35.97 || lon < -17.16 || lon > -1.01) return null;
    if (lat >= 31.5) return "26191";
    if (lat >= 27.67) return "26192";
    if (lat >= 24.3) return "26194";
    return "26195";
  }

  function dansZone(lat, lon, code) {
    const z = ZONES[code];
    return lat >= z.s && lat <= z.n && lon >= z.o && lon <= z.e;
  }

  // Ordre de grandeur de l'erreur en Lambert : GPS et passage de système combinés.
  function erreurTotale(precisionGps) {
    return Math.hypot(precisionGps, PRECISION_DATUM);
  }

  /* ---------- 3. Distances au sol ---------- */

  // Distance horizontale sur l'ellipsoïde entre deux points proches (moins de quelques km).
  function distance(a, b) {
    const p = ((a.lat + b.lat) / 2) * RAD, s = Math.sin(p), w = 1 - WGS84.e2 * s * s;
    const M = (WGS84.a * (1 - WGS84.e2)) / Math.pow(w, 1.5);
    const N = WGS84.a / Math.sqrt(w);
    return Math.hypot(M * (b.lat - a.lat) * RAD, N * Math.cos(p) * (b.lon - a.lon) * RAD);
  }

  /* ---------- 4. Mesure moyennée ---------- */

  function mediane(v) {
    const t = [...v].sort((a, b) => a - b), k = t.length >> 1;
    return t.length % 2 ? t[k] : (t[k - 1] + t[k]) / 2;
  }

  const MIN_RETENUES = 5;

  /* mesures : [{lat, lon, acc, alt, altAcc}]
   * a) écarte les précisions pires que 2 fois la médiane, ou pires que 30 m ;
   * b) écarte les positions trop loin du centre (3 écarts robustes, au moins 3 m) ;
   * c) moyenne pondérée par 1 / précision².
   * La précision rendue n'est PAS divisée par la racine du nombre de mesures : les erreurs
   * GPS successives se ressemblent, la moyenne ne les fait donc pas disparaître. */
  function moyenne(mesures) {
    const total = mesures.length;
    const bonnes = mesures.filter((m) => valide(m.lat, m.lon) && m.acc > 0);
    if (!bonnes.length) return { ok: false, total, retenues: 0 };
    const seuil = Math.min(30, 2 * mediane(bonnes.map((m) => m.acc)));
    let garde = bonnes.filter((m) => m.acc <= seuil);
    if (garde.length) {
      const centre = { lat: mediane(garde.map((m) => m.lat)), lon: mediane(garde.map((m) => m.lon)) };
      const ecarts = garde.map((m) => distance(m, centre));
      const limite = Math.max(3, 3 * 1.4826 * mediane(ecarts));
      garde = garde.filter((m, i) => ecarts[i] <= limite);
    }
    if (garde.length < MIN_RETENUES) return { ok: false, total, retenues: garde.length };
    const pond = (liste, val, prec) => {
      let s = 0, w = 0;
      for (const m of liste) { const q = 1 / (prec(m) * prec(m)); s += q * val(m); w += q; }
      return s / w;
    };
    const lat = pond(garde, (m) => m.lat, (m) => m.acc);
    const lon = pond(garde, (m) => m.lon, (m) => m.acc);
    // Dispersion : écart quadratique moyen des positions retenues autour de la moyenne.
    const dispersion = Math.sqrt(pond(garde, (m) => distance(m, { lat, lon }) ** 2, (m) => m.acc));
    const acc = Math.max(mediane(garde.map((m) => m.acc)), dispersion);
    const hauts = garde.filter((m) => Number.isFinite(m.alt) && m.altAcc > 0);
    let alt = null, altAcc = null, altDispersion = null;
    if (hauts.length >= MIN_RETENUES) {
      alt = pond(hauts, (m) => m.alt, (m) => m.altAcc);
      altDispersion = Math.sqrt(pond(hauts, (m) => (m.alt - alt) ** 2, (m) => m.altAcc));
      altAcc = Math.max(mediane(hauts.map((m) => m.altAcc)), altDispersion);
    }
    return { ok: true, total, retenues: garde.length, lat, lon, acc, dispersion, alt, altAcc, altDispersion };
  }

  /* ---------- 5. Déclinaison magnétique, modèle WMM2025 (NOAA / BGS) ---------- */

  const WMM_DEBUT = 2025, WMM_FIN = 2030; // valable jusqu'au 31 décembre 2029 inclus
  // Pour n = 1..12 et m = 0..n : g, h (nT) puis leur variation annuelle.
  const WMM = [
    -29351.8,0,12,0, -1410.8,4545.4,9.7,-21.5,
    -2556.6,0,-11.6,0, 2951.1,-3133.6,-5.2,-27.7, 1649.3,-815.1,-8,-12.1,
    1361,0,-1.3,0, -2404.1,-56.6,-4.2,4, 1243.8,237.5,0.4,-0.3, 453.6,-549.5,-15.6,-4.1,
    895,0,-1.6,0, 799.5,278.6,-2.4,-1.1, 55.7,-133.9,-6,4.1, -281.1,212,5.6,1.6, 12.1,-375.6,-7,-4.4,
    -233.2,0,0.6,0, 368.9,45.4,1.4,-0.5, 187.2,220.2,0,2.2, -138.7,-122.9,0.6,0.4, -142,43,2.2,1.7, 20.9,106.1,0.9,1.9,
    64.4,0,-0.2,0, 63.8,-18.4,-0.4,0.3, 76.9,16.8,0.9,-1.6, -115.7,48.8,1.2,-0.4, -40.9,-59.8,-0.9,0.9, 14.9,10.9,0.3,0.7, -60.7,72.7,0.9,0.9,
    79.5,0,0,0, -77,-48.9,-0.1,0.6, -8.8,-14.4,-0.1,0.5, 59.3,-1,0.5,-0.8, 15.8,23.4,-0.1,0, 2.5,-7.4,-0.8,-1, -11.1,-25.1,-0.8,0.6, 14.2,-2.3,0.8,-0.2,
    23.2,0,-0.1,0, 10.8,7.1,0.2,-0.2, -17.5,-12.6,0,0.5, 2,11.4,0.5,-0.4, -21.7,-9.7,-0.1,0.4, 16.9,12.7,0.3,-0.5, 15,0.7,0.2,-0.6, -16.8,-5.2,0,0.3, 0.9,3.9,0.2,0.2,
    4.6,0,0,0, 7.8,-24.8,-0.1,-0.3, 3,12.2,0.1,0.3, -0.2,8.3,0.3,-0.3, -2.5,-3.3,-0.3,0.3, -13.1,-5.2,0,0.2, 2.4,7.2,0.3,-0.1, 8.6,-0.6,-0.1,-0.2, -8.7,0.8,0.1,0.4, -12.9,10,-0.1,0.1,
    -1.3,0,0.1,0, -6.4,3.3,0,0, 0.2,0,0.1,0, 2,2.4,0.1,-0.2, -1,5.3,0,0.1, -0.6,-9.1,-0.3,-0.1, -0.9,0.4,0,0.1, 1.5,-4.2,-0.1,0, 0.9,-3.8,-0.1,-0.1, -2.7,0.9,0,0.2, -3.9,-9.1,0,0,
    2.9,0,0,0, -1.5,0,0,0, -2.5,2.9,0,0.1, 2.4,-0.6,0,0, -0.6,0.2,0,0.1, -0.1,0.5,-0.1,0, -0.6,-0.3,0,0, -0.1,-1.2,0,0.1, 1.1,-1.7,-0.1,0, -1,-2.9,-0.1,0, -0.2,-1.8,-0.1,0, 2.6,-2.3,-0.1,0,
    -2,0,0,0, -0.2,-1.3,0,0, 0.3,0.7,0,0, 1.2,1,0,-0.1, -1.3,-1.4,0,0.1, 0.6,0,0,0, 0.6,0.6,0.1,0, 0.5,-0.1,0,0, -0.1,0.8,0,0, -0.4,0.1,0,0, -0.2,-1,-0.1,0, -1.3,0.1,0,0, -0.7,0.2,-0.1,-0.1,
  ];

  function anneeDecimale(date) {
    const a = date.getUTCFullYear(), d = Date.UTC(a, 0, 1), f = Date.UTC(a + 1, 0, 1);
    return a + (date.getTime() - d) / (f - d);
  }

  // Champ magnétique : composantes nord X, est Y, bas Z (nT) et déclinaison D (degrés, + vers l'est).
  // hKm : hauteur en km. Rend null hors de la période de validité du modèle.
  function champMagnetique(lat, lon, hKm, annee) {
    if (!valide(lat, lon) || !(annee >= WMM_DEBUT && annee < WMM_FIN)) return null;
    const p = lat * RAD, l = lon * RAD, sp = Math.sin(p), cp = Math.cos(p);
    const N = WGS84.a / 1000 / Math.sqrt(1 - WGS84.e2 * sp * sp);
    const rho = (N + hKm) * cp, zz = (N * (1 - WGS84.e2) + hKm) * sp;
    const r = Math.hypot(rho, zz), pc = Math.asin(zz / r); // latitude géocentrique
    const ct = Math.sin(pc), st = Math.cos(pc), dt = annee - WMM_DEBUT;
    // Fonctions de Legendre semi-normalisées de Schmidt et leur dérivée selon la colatitude.
    const P = [[1]], dP = [[0]];
    let Br = 0, Bt = 0, Bp = 0, i = 0;
    for (let n = 1; n <= 12; n++) {
      P[n] = []; dP[n] = [];
      const puiss = Math.pow(6371.2 / r, n + 2);
      for (let m = 0; m <= n; m++) {
        if (m === n) {
          const c = n === 1 ? 1 : Math.sqrt((2 * n - 1) / (2 * n));
          P[n][n] = c * st * P[n - 1][n - 1];
          dP[n][n] = c * (st * dP[n - 1][n - 1] + ct * P[n - 1][n - 1]);
        } else {
          const c = Math.sqrt(n * n - m * m), k = 2 * n - 1;
          const q = m <= n - 2 ? Math.sqrt((n - 1) * (n - 1) - m * m) : 0;
          const P2 = q ? P[n - 2][m] : 0, dP2 = q ? dP[n - 2][m] : 0;
          P[n][m] = (k * ct * P[n - 1][m] - q * P2) / c;
          dP[n][m] = (k * (ct * dP[n - 1][m] - st * P[n - 1][m]) - q * dP2) / c;
        }
        const g = WMM[i] + dt * WMM[i + 2], h = WMM[i + 1] + dt * WMM[i + 3];
        i += 4;
        const cm = Math.cos(m * l), sm = Math.sin(m * l), s = g * cm + h * sm;
        Br += (n + 1) * puiss * s * P[n][m];
        Bt -= puiss * s * dP[n][m];
        Bp += (puiss * m * (g * sm - h * cm) * P[n][m]) / st;
      }
    }
    // Du repère géocentrique au repère géodésique.
    const d = p - pc, Xc = -Bt, Zc = -Br;
    const X = Xc * Math.cos(d) + Zc * Math.sin(d);
    const Z = Zc * Math.cos(d) - Xc * Math.sin(d);
    return { X, Y: Bp, Z, D: Math.atan2(Bp, X) / RAD };
  }

  function declinaison(lat, lon, hM, date) {
    const c = champMagnetique(lat, lon, (Number.isFinite(hM) ? hM : 0) / 1000, anneeDecimale(date));
    return c ? c.D : null;
  }

  /* ---------- 6. Directions ---------- */

  const norme360 = (a) => ((a % 360) + 360) % 360;

  /* cap : cap magnétique de l'iPhone. Règles de signe :
   *   cap géographique = cap magnétique + déclinaison (est = +)
   *   cap Lambert      = cap géographique - convergence (est = +) */
  function corrigerCap(cap, nord, decl, conv) {
    if (!Number.isFinite(cap)) return null;
    if (nord === "magnetique") return norme360(cap);
    if (!Number.isFinite(decl)) return null;
    if (nord === "geographique") return norme360(cap + decl);
    if (nord === "lambert" && Number.isFinite(conv)) return norme360(cap + decl - conv);
    return null;
  }

  /* ---------- 7. Export CSV pour un Excel en français ---------- */

  // Point-virgule entre colonnes, virgule décimale, accents protégés par la marque UTF-8.
  function nombreCsv(v, dec) {
    return Number.isFinite(v) ? v.toFixed(dec).replace(".", ",") : "indisponible";
  }
  function texteCsv(t) {
    let s = String(t ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // empêche Excel d'exécuter un texte comme formule
    return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function csv(lignes) {
    return "\uFEFF" + lignes.map((l) => l.join(";")).join("\r\n") + "\r\n";
  }

  const Geo = {
    ZONES, PRECISION_DATUM, DATUM_LAT_MIN, MIN_RETENUES, versLambert, wgs84VersMerchich, zoneConseillee,
    dansZone, erreurTotale, distance, moyenne, champMagnetique, declinaison, anneeDecimale,
    corrigerCap, norme360, nombreCsv, texteCsv, csv, WMM,
  };
  if (typeof module !== "undefined") module.exports = Geo;
  else racine.Geo = Geo;
})(this);
