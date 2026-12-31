/* trace.js : enregistrement d'un parcours de conduite.
 * Un tracé est fait de segments : une pause, un écran verrouillé ou un trou du GPS ferme le segment.
 * Le vide entre deux segments n'est jamais relié ni compté, car personne ne l'a mesuré. */
(function () {
  "use strict";
  const A = window.App, $ = A.$;
  const ACC_MAX = 20;      // mètres : au-delà, la mesure est écartée
  const PAS = 3;           // mètres entre deux points gardés
  const TROU = 30e3;       // silence du GPS au-delà duquel on ferme le segment
  const VITESSE_MAX = 50;  // m/s : au-delà, c'est un saut du GPS

  let traces = A.Memoire.lire("traces", []);
  let cours = A.Memoire.lire("trace-en-cours", null);
  let dernierBon = null;   // dernière position assez précise, même si elle n'a pas été gardée
  let dernierEcrit = 0, message = null, ecranLibre = false;
  if (cours) cours.marche = false; // application relancée : le tracé attend en pause

  /* Un point gardé : [latitude, longitude, z ou null, précision, heure] */
  const pos = (p) => ({ lat: p[0], lon: p[1] });

  function longueur(segments) {
    let l = 0;
    for (const s of segments) for (let i = 1; i < s.length; i++) l += Geo.distance(pos(s[i - 1]), pos(s[i]));
    return l;
  }
  const nbPoints = (segments) => segments.reduce((n, s) => n + s.length, 0);
  const segmentsUtiles = (t) => t.segments.filter((s) => s.length > 1);

  function ecrire(force) {
    if (!cours || (!force && Date.now() - dernierEcrit < 5000)) return;
    dernierEcrit = Date.now();
    A.garder("trace-en-cours", cours);
  }

  function nouveauSegment() {
    const s = cours.segments;
    if (!s.length || s[s.length - 1].length) s.push([]);
  }

  function ajouter(m) {
    const z = Number.isFinite(m.alt) ? m.alt + cours.correction : null;
    cours.segments[cours.segments.length - 1].push([m.lat, m.lon, z, m.acc, m.t]);
  }

  // Appelée par app.js à chaque position reçue.
  function recevoir(m) {
    if (!cours || !cours.marche) return;
    if (m.t < cours.reprise) return; // position mise en mémoire avant le départ
    if (m.acc > ACC_MAX) { cours.ecartees++; afficher(); return; }
    if (dernierBon && m.t - dernierBon.t > TROU && cours.segments[cours.segments.length - 1].length) {
      nouveauSegment();
      message = ["Le GPS s'est tu pendant " + A.fr((m.t - dernierBon.t) / 1000, 0) + " s : ce morceau manque, un nouveau segment commence.", true];
    }
    const seg = cours.segments[cours.segments.length - 1], d = seg.length ? Geo.distance(pos(seg[seg.length - 1]), m) : Infinity;
    if (seg.length && dernierBon && Geo.distance(dernierBon, m) / Math.max(1, (m.t - dernierBon.t) / 1000) > VITESSE_MAX) {
      cours.ecartees++; afficher(); return;
    }
    dernierBon = m;
    // Un GPS à l'arrêt « tremble » : sans ce pas minimal, la longueur gonflerait toute seule.
    if (d >= Math.max(PAS, m.acc / 2)) { ajouter(m); ecrire(false); }
    afficher();
  }

  // Ajoute le bout de la conduite, même s'il est à moins de 3 m du dernier point gardé.
  function fermerBout() {
    const seg = cours.segments[cours.segments.length - 1];
    if (seg && seg.length && dernierBon && Date.now() - dernierBon.t < 10e3 &&
      Geo.distance(pos(seg[seg.length - 1]), dernierBon) >= 1) ajouter(dernierBon);
  }

  async function garderEcran() {
    ecranLibre = false;
    ecranLibre = !(await A.veille.allumer("trace"));
    afficher();
  }

  function demarrer() {
    if (!A.gpsActif()) A.demarrer();
    if (!cours) {
      const c = A.lireCalage();
      cours = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), zone: A.reglages.zone, debut: Date.now(), segments: [], ecartees: 0,
        correction: c ? c.correction : 0, refZ: A.altitude({ alt: 0, altAcc: 1 }).ref };
    }
    cours.marche = true;
    cours.reprise = Date.now() - 1500;
    dernierBon = null;
    message = null;
    nouveauSegment();
    garderEcran();
    ecrire(true);
    afficher();
  }

  function pause() {
    if (!cours || !cours.marche) return;
    fermerBout();
    cours.marche = false;
    A.veille.eteindre("trace");
    ecrire(true);
    afficher();
  }

  function terminer() {
    pause();
    if (!segmentsUtiles(cours).length) {
      if (!confirm("Ce tracé a moins de deux points : il n'a pas de longueur. L'abandonner ?")) return;
      effacerCours();
      return;
    }
    $("trace-fiche-mesure").textContent = resume(cours);
    $("trace-nom").value = "Tracé " + (traces.length + 1);
    $("trace-note").value = "";
    A.erreurFiche("trace-erreur", "");
    $("trace-fiche").showModal();
  }

  function effacerCours() {
    cours = null; dernierBon = null; message = null;
    A.garder("trace-en-cours", null);
    afficher();
  }

  function valider() {
    const nom = $("trace-nom").value.trim();
    if (!nom) return A.erreurFiche("trace-erreur", "Donnez un nom au tracé.");
    const segments = segmentsUtiles(cours), s = segments[segments.length - 1];
    const t = { id: cours.id, nom, note: $("trace-note").value.trim(), zone: cours.zone, debut: cours.debut, fin: s[s.length - 1][4], segments, ecartees: cours.ecartees, refZ: cours.refZ };
    const suite = [...traces, t];
    if (!A.garder("traces", suite)) return A.erreurFiche("trace-erreur", "L'iPhone a refusé d'enregistrer. Le tracé reste en pause : libérez de l'espace puis recommencez.");
    traces = suite;
    $("trace-fiche").close();
    effacerCours();
    A.bandeau("Tracé « " + nom + " » enregistré.", false);
    afficherListe();
  }

  const resume = (t) => {
    const s = segmentsUtiles(t);
    return "Longueur " + A.metres(longueur(s), 1) + ", " + nbPoints(s) + " points, " + s.length + (s.length > 1 ? " segments. " : " segment. ") + A.nomZone(t.zone) + ".";
  };

  /* ---------- Affichage ---------- */

  function afficher() {
    const m = A.affichable(), l = cours ? longueur(cours.segments) : null;
    $("trace-longueur").textContent = l === null ? A.ABSENT : A.metres(l, l < 1000 ? 1 : 0);
    $("trace-longueur").className = l === null ? "absent" : "";
    $("trace-points").textContent = cours ? String(nbPoints(cours.segments)) : "0";
    $("trace-segments").textContent = cours ? String(cours.segments.filter((s) => s.length).length) : "0";
    $("trace-ecartees").textContent = cours ? String(cours.ecartees) : "0";
    $("trace-precision").textContent = m ? A.plusMoins(m.acc) : A.ABSENT;
    const etat = !cours ? "Aucun tracé en cours." : !cours.marche ? "Tracé en pause." : nbPoints(cours.segments) ? "Enregistrement en cours." : "Attente d'une position à moins de 20 m près.";
    if ($("trace-etat").textContent !== etat) $("trace-etat").textContent = etat;
    const a = [];
    if (message) a.push(message);
    if (cours && cours.marche && m && m.acc > ACC_MAX) a.push(["Signal trop faible (± " + A.fr(m.acc, 0) + " m) : rien n'est gardé pour l'instant.", true]);
    if (cours && cours.marche && !m) a.push(["Pas de position GPS.", true]);
    if (cours && cours.marche && ecranLibre) a.push(["Cet iPhone ne laisse pas l'application garder l'écran allumé. Réglez Verrouillage automatique sur « Jamais » pendant le tracé.", true]);
    const z = m && Geo.zoneConseillee(m.lat, m.lon);
    if (cours && m && z !== cours.zone) a.push(["Vous êtes hors de la zone Lambert de ce tracé (" + Geo.ZONES[cours.zone].nom + ").", true]);
    A.alertes($("trace-alertes"), a);
    $("trace-demarrer").hidden = !!(cours && cours.marche);
    $("trace-demarrer").textContent = cours ? "Reprendre" : "Démarrer le tracé";
    $("trace-pause").hidden = !(cours && cours.marche);
    $("trace-terminer").hidden = !cours;
  }

  function afficherListe() {
    $("traces-resume").textContent = traces.length ? traces.length + (traces.length > 1 ? " tracés gardés dans cet iPhone." : " tracé gardé dans cet iPhone.") : "Aucun tracé enregistré.";
    $("traces-liste").replaceChildren(...[...traces].reverse().map((t) => {
      const li = A.creer("li"), bs = A.creer("div", undefined, "boutons");
      li.append(A.creer("h2", t.nom), A.creer("p", A.dateFr(t.debut)), A.creer("p", resume(t)));
      if (t.note) li.append(A.creer("p", t.note));
      const nom = "trace_" + fichier(t.nom) + "_" + A.horodatage();
      bs.append(A.bouton("CSV", () => A.partager(nom + ".csv", "text/csv", csvTrace(t))),
        A.bouton("GeoJSON", () => A.partager(nom + ".geojson", "application/geo+json", geojson(t))),
        A.bouton("Supprimer", () => supprimer(t)));
      li.append(bs);
      return li;
    }));
  }

  function supprimer(t) {
    if (!confirm("Supprimer « " + t.nom + " » ? Cette action est définitive.")) return;
    const suite = traces.filter((q) => q.id !== t.id);
    if (!A.garder("traces", suite)) return;
    traces = suite;
    afficherListe();
  }

  /* ---------- Exports ---------- */

  // Nom de fichier sans accent ni caractère interdit.
  const fichier = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "sans-nom";

  function csvTrace(t) {
    const n = Geo.nombreCsv, x = Geo.texteCsv;
    const lignes = [["Tracé", "Segment", "Point", "X (m)", "Y (m)", "Z (m)", "Référence de Z", "Précision GPS (m)", "Zone Lambert", "Code EPSG",
      "Latitude WGS84", "Longitude WGS84", "Date", "Heure", "Longueur cumulée (m)"]];
    let cumul = 0;
    segmentsUtiles(t).forEach((s, i) => s.forEach((p, j) => {
      if (j) cumul += Geo.distance(pos(s[j - 1]), pos(p));
      const l = Geo.versLambert(p[0], p[1], t.zone);
      lignes.push([x(t.nom), i + 1, j + 1, n(l.x, 2), n(l.y, 2), n(p[2], 2), p[2] === null ? A.ABSENT : x(t.refZ), n(p[3], 1), x(Geo.ZONES[t.zone].nom), t.zone,
        n(p[0], 7), n(p[1], 7), A.jour(p[4]), A.heure(p[4]), n(cumul, 2)]);
    }));
    return Geo.csv(lignes);
  }

  // La norme GeoJSON impose longitude, latitude en WGS84 : QGIS le place sans réglage.
  function geojson(t) {
    const lignes = segmentsUtiles(t).map((s) => s.map((p) => [Number(p[1].toFixed(7)), Number(p[0].toFixed(7))]));
    return JSON.stringify({
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        properties: {
          nom: t.nom, note: t.note, longueur_m: Number(longueur(segmentsUtiles(t)).toFixed(2)), segments: lignes.length,
          debut: new Date(t.debut).toISOString(), fin: new Date(t.fin).toISOString(),
          precision_gps_max_m: Number(Math.max(...segmentsUtiles(t).map((s) => s.reduce((a, p) => Math.max(a, p[3]), 0))).toFixed(1)),
          zone_lambert: Geo.ZONES[t.zone].nom, code_epsg_lambert: Number(t.zone),
        },
        geometry: lignes.length === 1 ? { type: "LineString", coordinates: lignes[0] } : { type: "MultiLineString", coordinates: lignes },
      }],
    }, null, 1);
  }

  /* ---------- Mise en route ---------- */

  let sortie = 0;
  document.addEventListener("visibilitychange", () => {
    if (!cours || !cours.marche) return;
    if (document.visibilityState !== "visible") { sortie = Date.now(); fermerBout(); ecrire(true); return; }
    // iOS gèle le suivi hors écran : le morceau manquant n'est pas relié.
    const s = Math.round((Date.now() - sortie) / 1000);
    nouveauSegment();
    dernierBon = null;
    cours.reprise = Date.now() - 1500;
    message = ["Suivi interrompu pendant " + A.fr(s, 0) + " s, hors de l'application ou écran verrouillé. Ce morceau manque, un nouveau segment commence.", true];
    garderEcran();
  });
  window.addEventListener("pagehide", () => { if (cours && cours.marche) ecrire(true); });
  setInterval(() => { if (cours) afficher(); }, 1000);

  A.auditeurs.push(recevoir);
  $("trace-demarrer").addEventListener("click", demarrer);
  $("trace-pause").addEventListener("click", pause);
  $("trace-terminer").addEventListener("click", terminer);
  $("trace-valider").addEventListener("click", valider);
  $("trace-annuler").addEventListener("click", () => $("trace-fiche").close());
  if (cours) message = ["Tracé retrouvé : l'application s'était fermée. Reprenez-le ou terminez-le.", false];
  afficher();
  afficherListe();

  A.lireTraces = () => traces;
  A.traceEnCours = () => cours;
  A.rechargerTraces = () => { traces = A.Memoire.lire("traces", []); afficherListe(); };
})();
