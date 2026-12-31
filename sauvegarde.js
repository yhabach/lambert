/* sauvegarde.js : tout mettre dans un fichier, et le relire.
 * L'import ajoute les points et tracés absents ; il ne supprime et ne remplace jamais rien. */
(function () {
  "use strict";
  const A = window.App, $ = A.$;
  const FORMAT = "lambert-maroc";

  function afficher() {
    const total = A.lirePoints().length + A.lireTraces().length, s = A.Memoire.lire("sauvegarde", null);
    const vieux = total && (!s || Date.now() - s > 7 * 86400e3);
    const e = $("sauvegarde-etat");
    e.textContent = (s ? "Dernière sauvegarde : " + A.dateFr(s) + "." : "Aucune sauvegarde faite.") +
      (vieux ? " Exportez-en une : si l'icône est supprimée ou l'iPhone perdu, tout est perdu." : "");
    e.className = vieux ? "alerte" : "";
  }

  async function exporter() {
    const contenu = JSON.stringify({
      format: FORMAT, version: 1, date: new Date().toISOString(), points: A.lirePoints(), traces: A.lireTraces(),
      calage: A.lireCalage(), reglages: A.reglages,
    });
    if (await A.partager("sauvegarde_lambert_" + A.horodatage() + ".json", "application/json", contenu)) {
      A.garder("sauvegarde", Date.now());
      A.bandeau("Vérifiez que le fichier de sauvegarde est bien rangé à l'endroit choisi.", false);
      afficher();
    }
  }

  /* Contrôle strict : un fichier abîmé est refusé en entier plutôt qu'importé à moitié. */
  const nombre = (v) => typeof v === "number" && Number.isFinite(v);
  const ouVide = (v) => v === null || v === undefined || nombre(v);
  const texte = (v) => typeof v === "string" && v.length <= 2000;
  const lieu = (a, o) => nombre(a) && nombre(o) && Math.abs(a) <= 90 && Math.abs(o) <= 180;
  const zone = (z) => typeof z === "string" && Object.prototype.hasOwnProperty.call(Geo.ZONES, z);

  const bonPoint = (p) => p && texte(p.id) && p.id && texte(p.nom) && texte(p.type) && texte(p.note) && zone(p.zone) && nombre(p.x) && nombre(p.y) &&
    ouVide(p.z) && nombre(p.acc) && ouVide(p.accZ) && lieu(p.lat, p.lon) && nombre(p.date) && ouVide(p.retenues) && ouVide(p.dispersion) &&
    ouVide(p.corrZ) && (p.refZ === null || p.refZ === undefined || texte(p.refZ));
  const bonTrace = (t) => t && texte(t.id) && t.id && texte(t.nom) && texte(t.note) && zone(t.zone) && nombre(t.debut) && nombre(t.fin) && texte(t.refZ) &&
    Array.isArray(t.segments) && t.segments.length > 0 && t.segments.every((s) => Array.isArray(s) && s.length > 1 &&
      s.every((p) => Array.isArray(p) && lieu(p[0], p[1]) && ouVide(p[2]) && nombre(p[3]) && nombre(p[4])));
  const bonCalage = (c) => c && nombre(c.correction) && nombre(c.date) && texte(c.lieu) && lieu(c.lat, c.lon) && nombre(c.prec) && nombre(c.altitude);

  function lire(contenu) {
    let s;
    try { s = JSON.parse(contenu); } catch (e) { return null; }
    if (!s || s.format !== FORMAT || s.version !== 1 || !Array.isArray(s.points) || !Array.isArray(s.traces)) return null;
    if (!s.points.every(bonPoint) || !s.traces.every(bonTrace)) return null;
    if (s.calage && !bonCalage(s.calage)) return null;
    return s;
  }

  async function importer() {
    const champ = $("sauvegarde-fichier"), f = champ.files[0];
    if (!f) return;
    let s = null;
    try { s = lire(await f.text()); } catch (e) { s = null; }
    champ.value = ""; // permet de choisir de nouveau le même fichier
    if (!s) { A.bandeau("Ce fichier n'est pas une sauvegarde valable. Rien n'a été changé.", true); return; }
    const points = A.lirePoints(), traces = A.lireTraces();
    const absents = (ici, venus) => { const vus = new Set(ici.map((e) => e.id)); return venus.filter((e) => !vus.has(e.id) && vus.add(e.id)); };
    const np = absents(points, s.points), nt = absents(traces, s.traces);
    const calage = !A.lireCalage() && s.calage ? s.calage : null;
    if (!np.length && !nt.length && !calage) { A.bandeau("Tout ce que contient cette sauvegarde est déjà dans l'iPhone.", false); return; }
    if (!confirm("Ajouter " + np.length + " point(s) et " + nt.length + " tracé(s)" + (calage ? ", ainsi que le calage d'altitude" : "") + " ? Rien ne sera remplacé.")) return;
    const vide = !points.length && !traces.length;
    if (!A.garder("points", [...points, ...np])) return;
    if (!A.garder("traces", [...traces, ...nt])) { // pas de demi-import
      A.garder("points", points);
      A.bandeau("Pas assez de place dans l'iPhone : rien n'a été importé.", true);
      return;
    }
    if (calage) A.garder("calage", calage);
    if (vide && s.reglages && zone(s.reglages.zone)) A.choisirZone(s.reglages.zone);
    A.recharger();
    A.rechargerTraces();
    afficher();
    A.bandeau("Import terminé : " + np.length + " point(s) et " + nt.length + " tracé(s) ajoutés.", false);
  }

  $("sauvegarde-exporter").addEventListener("click", exporter);
  $("sauvegarde-importer").addEventListener("click", () => $("sauvegarde-fichier").click());
  $("sauvegarde-fichier").addEventListener("change", importer);
  $("onglet-points").addEventListener("click", afficher);
  afficher();
})();
