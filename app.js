/* app.js : lecture des capteurs, affichage, points. Les calculs sont dans geo.js.
 * Règle suivie partout : une mesure absente s'affiche « indisponible », jamais une valeur supposée. */
(function () {
  "use strict";
  const VERSION = "2.1";
  const $ = (id) => document.getElementById(id);
  const ABSENT = "indisponible";

  const AGE_FRAIS = 10e3;   // au-delà, la position est signalée comme ancienne
  const AGE_PERDU = 60e3;   // au-delà, elle n'est plus affichée
  const TYPES = ["Conduite", "Vanne", "Réservoir", "Fuite", "Ventouse", "Vidange", "Regard", "Branchement",
    "Compteur", "Borne fontaine", "Poteau incendie", "Station de pompage", "Forage", "Repère NGM", "Autre"];
  const NORDS = { magnetique: "nord magnétique", geographique: "nord géographique", lambert: "nord Lambert" };

  /* ---------- 1. Données gardées dans l'iPhone ---------- */

  const Memoire = {
    lire(cle, defaut) {
      try {
        const t = localStorage.getItem("lambert." + cle);
        return t === null ? defaut : JSON.parse(t);
      } catch (e) { return defaut; }
    },
    ecrire(cle, valeur) { // rend false si l'iPhone refuse (mémoire pleine, navigation privée)
      try { localStorage.setItem("lambert." + cle, JSON.stringify(valeur)); return true; }
      catch (e) { return false; }
    },
  };
  const reglages = Object.assign({ zone: "26191", nord: "magnetique", duree: 45 }, Memoire.lire("reglages", {}));
  if (!Geo.ZONES[reglages.zone]) reglages.zone = "26191";
  if (!NORDS[reglages.nord]) reglages.nord = "magnetique";
  if (![30, 45, 60].includes(reglages.duree)) reglages.duree = 45;
  let points = Memoire.lire("points", []);
  let calage = Memoire.lire("calage", null); // { correction, date, lieu, lat, lon, prec, altitude }

  function garder(cle, valeur) {
    const ok = Memoire.ecrire(cle, valeur);
    if (!ok) bandeau("L'iPhone a refusé d'enregistrer. Exportez vos points et libérez de l'espace.", true);
    return ok;
  }

  /* ---------- 2. Outils d'affichage ---------- */

  const fr = (v, dec) => v.toLocaleString("fr-FR", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const metres = (v, dec) => (Number.isFinite(v) ? fr(v, dec) + " m" : ABSENT);
  const signe = (v, dec) => (v >= 0 ? "+" : "") + fr(v, dec);
  const plusMoins = (v) => (Number.isFinite(v) ? "± " + fr(v, v < 10 ? 1 : 0) + " m" : ABSENT);
  const dateFr = (t) => new Date(t).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
  const nomZone = (c) => Geo.ZONES[c].nom + " (EPSG:" + c + ")";

  function creer(balise, texte, classe) {
    const e = document.createElement(balise);
    if (texte !== undefined) e.textContent = texte;
    if (classe) e.className = classe;
    return e;
  }
  function bouton(texte, action) {
    const b = creer("button", texte);
    b.type = "button";
    b.addEventListener("click", action);
    return b;
  }
  // Remplit une liste d'avertissements : [[texte, grave]]. Ne touche l'écran que si le contenu change.
  function alertes(ul, liste) {
    const cle = JSON.stringify(liste);
    if (ul.dataset.cle === cle) return;
    ul.dataset.cle = cle;
    ul.replaceChildren(...liste.map(([t, grave]) => creer("li", t, grave ? "grave" : "")));
  }
  function bandeau(texte, grave) {
    $("bandeau-texte").textContent = texte;
    $("bandeau").className = "alerte" + (grave ? " grave" : "");
    $("bandeau").hidden = !texte;
  }
  function erreurFiche(id, texte) { $(id).textContent = texte; $(id).hidden = !texte; }

  /* ---------- 3. GPS ---------- */

  let suivi = null;       // identifiant du suivi GPS
  let position = null;    // dernière position reçue
  let erreurGps = "";
  let recentes = [];      // positions des 30 dernières secondes, pour caler l'altitude
  const auditeurs = [];   // autres parties de l'application averties de chaque position
  const SILENCE = 20e3;       // sans aucune réponse après ce délai, on propose de recommencer
  const REFUS_IMMEDIAT = 1500; // un refus plus rapide ne vient pas d'un doigt : l'iPhone n'a rien demandé
  const OPTIONS_GPS = { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 };
  // Ce que montre le bloc Diagnostic. Il ne contient aucune coordonnée.
  const journal = { demande: 0, repondu: false, positions: 0, refusEnMs: null, erreur: "aucune", secours: "non essayé" };

  // secours : vrai quand la demande suit un essai de rattrapage, pour ne jamais tourner en boucle.
  function demarrerGps(secours) {
    if (!("geolocation" in navigator)) { erreurGps = "Ce navigateur ne donne pas accès au GPS."; return; }
    if (suivi !== null) navigator.geolocation.clearWatch(suivi);
    erreurGps = "";
    $("aide-gps").hidden = true;
    const debut = Date.now();
    journal.demande = debut;
    journal.repondu = false;
    // Un refus immédiat peut arriver après l'arrêt de ce suivi : seule la dernière demande compte.
    const actuelle = (f) => (v) => { if (journal.demande === debut) f(v); };
    suivi = navigator.geolocation.watchPosition(actuelle(recevoir), actuelle((e) => refuser(e, secours === true)), OPTIONS_GPS);
  }

  // Dans une application posée sur l'écran d'accueil, iOS refuse parfois sans poser la question.
  // Une demande unique passe quelquefois : on l'essaie une seule fois, puis on relance le suivi.
  function rattraper() {
    const debut = journal.demande;
    journal.secours = "en cours";
    erreurGps = "Refus immédiat de l'iPhone. Deuxième essai en cours.";
    navigator.geolocation.getCurrentPosition(
      (p) => { if (journal.demande !== debut) return; journal.secours = "réussi"; demarrerGps(true); recevoir(p); },
      (e) => { if (journal.demande !== debut) return; journal.secours = "échoué (code " + e.code + ")"; refuser(e, true); },
      OPTIONS_GPS);
  }

  const muet = () => suivi !== null && !journal.repondu && Date.now() - journal.demande > SILENCE;

  function repondre() {
    const premiere = !journal.repondu;
    journal.repondu = true;
    // La boussole n'est demandée qu'une fois le GPS fixé : deux questions en même temps, iOS peut en perdre une.
    if (premiere && boussole.etat === "arret") demarrerBoussole(true);
  }

  function recevoir(p) {
    const c = p.coords, ici = Date.now();
    journal.positions++;
    journal.recue = ici;
    journal.heure = p.timestamp;
    if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude) || !(c.accuracy > 0)) return;
    // Heure de la mesure ; si l'horloge du GPS est incohérente, on prend l'heure de réception.
    const t = Math.abs(ici - p.timestamp) < 86400e3 ? Math.min(ici, p.timestamp) : ici;
    // Une altitude sans précision positive n'est pas valable (documentation Apple).
    const haut = Number.isFinite(c.altitude) && c.altitudeAccuracy > 0;
    position = {
      lat: c.latitude, lon: c.longitude, acc: c.accuracy,
      alt: haut ? c.altitude : null, altAcc: haut ? c.altitudeAccuracy : null, t,
    };
    erreurGps = "";
    $("aide-gps").hidden = true;
    recentes = recentes.filter((m) => position.t - m.t < 30e3);
    recentes.push(position);
    if (mesure && position.t >= mesure.debut) mesure.liste.push(position);
    auditeurs.forEach((f) => f(position));
    repondre();
    afficher();
  }

  function refuser(e, dejaRattrape) {
    journal.erreur = "code " + e.code + (e.message ? " : " + e.message : "") + ", à " + heure(Date.now());
    if (e.code === 1) {
      const delai = Date.now() - journal.demande;
      if (!dejaRattrape) journal.refusEnMs = delai;
      if (!dejaRattrape && !journal.repondu && delai < REFUS_IMMEDIAT) { rattraper(); afficher(); return; }
      erreurGps = journal.refusEnMs < REFUS_IMMEDIAT
        ? "L'iPhone refuse la position sans poser la question (code 1). Suivez les étapes ci-dessous."
        : "Accès à la position refusé (code 1). Suivez les étapes ci-dessous.";
      $("aide-gps").hidden = false;
      position = null;
      if (suivi !== null) navigator.geolocation.clearWatch(suivi);
      suivi = null; // le bouton Démarrer revient
    } else if (e.code === 2) erreurGps = "Le GPS ne trouve pas la position. Placez-vous à ciel ouvert.";
    else erreurGps = "Le GPS tarde à répondre. Placez-vous à ciel ouvert.";
    repondre();
    afficher();
  }

  const age = () => (position ? Date.now() - position.t : Infinity);
  const affichable = () => (position && age() <= AGE_PERDU ? position : null);
  const fraiche = () => (position && age() <= AGE_FRAIS ? position : null);

  /* ---------- 4. Altitude ---------- */

  // Seul Safari sur iPhone et iPad est documenté comme donnant une altitude « niveau de la mer ».
  const surIOS = "standalone" in navigator;
  const REF_BRUTE = surIOS ? "Niveau moyen de la mer (EGM2008, selon Apple)" : "Ellipsoïde WGS84 (norme web, à vérifier)";

  function altitude(m) {
    if (!m || !Number.isFinite(m.alt)) return { z: null, prec: null, ref: ABSENT, corr: null };
    if (!calage) return { z: m.alt, prec: m.altAcc, ref: REF_BRUTE, corr: null };
    // L'erreur commise le jour du calage reste dans la correction : on la combine à celle du moment.
    return {
      z: m.alt + calage.correction, prec: Math.hypot(m.altAcc, calage.prec),
      ref: "NGM, calée le " + dateFr(calage.date) + " (" + calage.lieu + ")", corr: calage.correction,
    };
  }

  /* ---------- 5. Avertissements sur la position ---------- */

  function avertir(m) {
    const l = [];
    if (!m) return l;
    if (m.acc > 500) l.push(["Position très imprécise. Vérifiez que « Position exacte » est activée dans les réglages de localisation de l'iPhone.", true]);
    else if (m.acc > 30) l.push(["Signal très faible (± " + fr(m.acc, 0) + " m). Ne reportez pas ce point sur un plan.", true]);
    else if (m.acc > 10) l.push(["Signal faible. Éloignez-vous des murs et des arbres, puis attendez.", false]);
    const z = Geo.zoneConseillee(m.lat, m.lon);
    if (!z) l.push(["Position hors des quatre zones Lambert du Maroc : X et Y ne sont pas utilisables.", true]);
    else if (z !== reglages.zone) l.push(["Mauvaise zone : cette position est en zone " + Geo.ZONES[z].nom + ".", true]);
    else {
      if (!Geo.dansZone(m.lat, m.lon, z)) l.push(["Position hors de l'emprise publiée de cette zone.", false]);
      if ([31.5, 27.67, 24.3].some((b) => Math.abs(m.lat - b) < 0.05))
        l.push(["Limite entre deux zones à moins de 6 km : vérifiez la zone du plan.", false]);
    }
    if (z && m.lat < Geo.DATUM_LAT_MIN) l.push(["Au sud de 27,66° N, l'erreur du passage en Merchich peut dépasser 7 m.", false]);
    if (calage && Number.isFinite(m.alt)) {
      const d = Geo.distance(m, calage);
      if (d > 5000) l.push(["Repère de calage à " + fr(d / 1000, 0) + " km : recalez l'altitude plus près.", false]);
      if (Date.now() - calage.date > 86400e3) l.push(["Calage de l'altitude vieux de plus d'un jour : refaites-le.", false]);
    }
    return l;
  }

  /* ---------- 6. Affichage de l'écran Position ---------- */

  function grand(id, v) {
    $(id).textContent = Number.isFinite(v) ? fr(v, 0) + " m" : ABSENT;
    $(id).className = Number.isFinite(v) ? "" : "absent";
  }

  function afficher() {
    const m = affichable(), a = age();
    const l = m && Geo.versLambert(m.lat, m.lon, reglages.zone);
    const h = altitude(m);
    grand("x", l ? l.x : null);
    grand("y", l ? l.y : null);
    grand("z", h.z);
    $("precision").textContent = m ? plusMoins(m.acc) : ABSENT;
    $("erreur").textContent = m ? "environ " + plusMoins(Geo.erreurTotale(m.acc)) : ABSENT;
    $("precision-z").textContent = plusMoins(h.prec === null ? NaN : h.prec);
    $("reference-z").textContent = h.ref;
    $("latitude").textContent = m ? fr(m.lat, 6) + "°" : ABSENT;
    $("longitude").textContent = m ? fr(m.lon, 6) + "°" : ABSENT;

    let etat = "GPS arrêté";
    if (erreurGps && !fraiche()) etat = erreurGps;
    else if (muet()) etat = "L'iPhone n'a pas répondu. Si une question est affichée, choisissez « Autoriser », sinon touchez « Relancer le GPS ».";
    else if (suivi !== null && !position) etat = "Recherche de la position";
    else if (m && a <= AGE_FRAIS) etat = "Position en direct";
    else if (m) etat = "Position ancienne : " + fr(a / 1000, 0) + " s";
    else if (suivi !== null) etat = "Position perdue, recherche en cours";
    if ($("etat").textContent !== etat) $("etat").textContent = etat;

    const liste = avertir(m);
    if (m && a > AGE_FRAIS) liste.unshift(["Cette position date de " + fr(Math.floor(a / 5000) * 5, 0) + " s. Attendez la suivante.", true]);
    alertes($("avertissements"), liste);
    const conseil = m && Geo.zoneConseillee(m.lat, m.lon);
    $("changer-zone").hidden = !conseil || conseil === reglages.zone;
    if (conseil) $("changer-zone").textContent = "Passer en zone " + Geo.ZONES[conseil].nom;

    // Un seul bouton en haut : le GPS d'abord, la boussole ensuite.
    const reste = suivi === null ? "Démarrer le GPS" : muet() ? "Relancer le GPS" : journal.repondu && boussole.etat === "arret" ? "Démarrer la boussole" : "";
    $("demarrer").hidden = !reste;
    if (reste && $("demarrer").textContent !== reste) $("demarrer").textContent = reste;
    $("mesurer").disabled = !fraiche() || !!mesure;
    $("enregistrer").disabled = !fraiche();
    afficherCalage();
    afficherBoussole();
    afficherDiagnostic();
  }

  function choisirZone(code) {
    reglages.zone = code;
    $("zone").value = code;
    garder("reglages", reglages);
    afficher();
    afficherResultat();
  }

  /* ---------- 7. Boussole ---------- */

  let boussole = { etat: "arret", t: 0 }; // etat : arret, attente, refus, absente, ok
  let lisse = null;                       // cap lissé, sous forme de vecteur

  // auto : essai sans appui, après la réponse du GPS. iOS peut l'exiger : le bouton prend alors le relais.
  async function demarrerBoussole(auto) {
    if (!("DeviceOrientationEvent" in window)) { boussole = { etat: "absente", t: 0 }; afficher(); return; }
    try {
      // iOS exige que cette demande parte d'un appui sur un bouton.
      if (typeof DeviceOrientationEvent.requestPermission === "function") {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r !== "granted") { boussole = { etat: "refus", t: 0 }; afficher(); return; }
      }
    } catch (e) { boussole = { etat: auto === true ? "arret" : "refus", t: 0 }; afficher(); return; }
    boussole = { etat: "attente", t: Date.now() };
    window.removeEventListener("deviceorientation", orienter);
    window.addEventListener("deviceorientation", orienter);
    afficher();
  }

  // Angle de l'écran : le cap d'iOS vise le haut de l'appareil, on le ramène au haut de l'écran.
  function angleEcran() {
    if (typeof window.orientation === "number") return window.orientation;
    return (screen.orientation && screen.orientation.angle) || 0;
  }

  let dessin = false;
  function orienter(e) {
    const cap = e.webkitCompassHeading, prec = e.webkitCompassAccuracy;
    if (typeof cap !== "number" || !Number.isFinite(cap)) return; // pas de boussole sur cet appareil
    const calibree = cap >= 0 && prec >= 0; // valeurs négatives : mesure non valable (Apple)
    boussole = {
      etat: "ok", t: Date.now(), calibree, prec,
      incline: Math.abs(e.beta) > 40 || Math.abs(e.gamma) > 40,
    };
    if (calibree) {
      const r = (cap + angleEcran()) * Math.PI / 180, k = lisse ? 0.25 : 1;
      const v = lisse || { s: 0, c: 0 };
      lisse = { s: v.s + k * (Math.sin(r) - v.s), c: v.c + k * (Math.cos(r) - v.c) };
    } else lisse = null;
    if (!dessin) { dessin = true; requestAnimationFrame(() => { dessin = false; afficherBoussole(); }); }
  }

  function afficherBoussole() {
    const m = affichable(), nord = reglages.nord;
    const decl = m ? Geo.declinaison(m.lat, m.lon, m.alt, new Date()) : null;
    const l = m && Geo.versLambert(m.lat, m.lon, reglages.zone);
    const conv = l ? l.convergence : null;
    const vivante = boussole.etat === "ok" && boussole.calibree && Date.now() - boussole.t < 3000 && lisse;
    const brut = vivante ? Geo.norme360(Math.atan2(lisse.s, lisse.c) * 180 / Math.PI) : null;
    const cap = Geo.corrigerCap(brut, nord, decl, conv);

    for (const n of Object.keys(NORDS)) $("nord-" + n).setAttribute("aria-pressed", String(n === nord));
    $("cap").textContent = cap === null ? ABSENT : fr(Math.round(cap) % 360, 0) + "°";
    $("cap").className = "cap" + (cap === null ? " absent" : "");
    $("rose").setAttribute("class", cap === null ? "absent" : "");
    $("rose").setAttribute("transform", "rotate(" + (cap === null ? 0 : (-cap).toFixed(1)) + ")");

    const d = ["Cap depuis le " + NORDS[nord] + (vivante ? ", ± " + fr(boussole.prec, 0) + "°" : "") + "."];
    if (nord !== "magnetique") d.push("Déclinaison : " + (decl === null ? ABSENT : signe(decl, 2) + "°") + " (est positif). Modèle WMM2025, expire le 31/12/2029.");
    if (nord === "lambert") d.push("Convergence des méridiens : " + (conv === null ? ABSENT : signe(conv, 2) + "°") + ".");
    const texte = d.join(" ");
    if ($("cap-detail").textContent !== texte) $("cap-detail").textContent = texte;

    const a = [], e = boussole.etat;
    if (e === "refus") a.push(["Accès à la boussole refusé. Fermez complètement l'application, rouvrez-la et choisissez « Autoriser ».", true]);
    if (e === "absente" || (e === "attente" && Date.now() - boussole.t > 4000)) a.push(["Cet appareil ne donne pas de boussole au navigateur.", true]);
    if (e === "ok" && !boussole.calibree) a.push(["Boussole non calibrée. Faites un huit avec l'iPhone, loin de tout métal.", true]);
    if (vivante && boussole.prec > 15) a.push(["Boussole perturbée : du métal ou un aimant est sans doute proche.", true]);
    if (vivante && boussole.incline) a.push(["Tenez l'iPhone à plat.", false]);
    if (vivante && nord !== "magnetique" && !m) a.push(["Ce nord a besoin d'une position GPS.", false]);
    else if (m && nord !== "magnetique" && decl === null) a.push(["Modèle magnétique expiré, ou date de l'iPhone fausse : seul le nord magnétique est utilisable.", true]);
    alertes($("avertissements-boussole"), a);
    $("activer-boussole").hidden = !(e === "arret" || e === "refus") || (e === "arret" && !journal.repondu);
  }

  /* ---------- 7 bis. Diagnostic : ce que l'iPhone répond, sans aucune coordonnée ---------- */

  let permission = "non lue";
  async function lirePermission() {
    try { permission = (await navigator.permissions.query({ name: "geolocation" })).state; }
    catch (e) { permission = "non donnée par ce navigateur"; }
  }

  function texteDiagnostic() {
    const il = (t) => (t ? "il y a " + fr(Math.max(0, Math.round((Date.now() - t) / 1000)), 0) + " s" : "jamais");
    const ETATS = { arret: "pas démarrée", attente: "démarrée, rien reçu", refus: "refusée", absente: "absente", ok: "reçue " + il(boussole.t) + ", ± " + boussole.prec + "°" };
    return [
      "Version " + VERSION + ", le " + dateFr(Date.now()),
      "Ouverte : " + (installee ? "depuis l'écran d'accueil" : "dans le navigateur"),
      "GPS : " + (suivi === null ? "arrêté" : journal.repondu ? "en marche" : "demandé, sans réponse") + ", demandé " + il(journal.demande),
      "Positions reçues : " + journal.positions + ", la dernière " + il(journal.recue) + (journal.recue ? ", mesurée " + il(journal.heure) : ""),
      "Précision : " + (position ? plusMoins(position.acc) : ABSENT) + ", altitude " + (position && position.alt !== null ? "donnée" : "absente"),
      "Dernière erreur : " + journal.erreur,
      "Délai du refus : " + (journal.refusEnMs === null ? "aucun refus" : fr(journal.refusEnMs, 0) + " ms") + ", deuxième essai " + journal.secours,
      "Autorisation annoncée : " + permission + " (iOS se trompe parfois)",
      "Boussole : " + ETATS[boussole.etat],
      "Navigateur : " + (navigator.userAgent || "inconnu"),
    ].join("\n");
  }

  function afficherDiagnostic() {
    if ($("diagnostic").open) $("diagnostic-texte").textContent = texteDiagnostic();
  }

  /* ---------- 8. Écran gardé allumé (mesure précise, tracé) ---------- */

  const veille = {
    verrou: null, demande: null, raisons: new Set(), // qui a besoin de l'écran : « mesure », « trace »
    async allumer(raison) {
      if (raison) this.raisons.add(raison);
      if (!this.raisons.size || !("wakeLock" in navigator) || this.verrou) return !!this.verrou;
      // Une seule demande à la fois, même si deux parties de l'application la font ensemble.
      if (!this.demande) this.demande = this.demander().finally(() => { this.demande = null; });
      return this.demande;
    },
    async demander() {
      try {
        const v = await navigator.wakeLock.request("screen");
        v.addEventListener("release", () => { if (this.verrou === v) this.verrou = null; });
        this.verrou = v;
        if (!this.raisons.size) this.eteindre();
        return true;
      } catch (e) { return false; }
    },
    eteindre(raison) {
      this.raisons.delete(raison);
      if (this.raisons.size) return;
      if (this.verrou) this.verrou.release().catch(() => {});
      this.verrou = null;
    },
  };

  /* ---------- 9. Mesure précise ---------- */

  let mesure = null;    // mesure en cours : { debut, duree, liste }
  let resultat = null;  // dernière moyenne calculée

  function commencerMesure() {
    if (!fraiche() || mesure) return;
    resultat = null;
    mesure = { debut: Date.now(), duree: reglages.duree * 1000, liste: [] };
    veille.allumer("mesure");
    $("mesure").hidden = false;
    $("mesure").scrollIntoView({ block: "center" });
    afficherMesure();
    afficher();
  }

  function afficherMesure() {
    if (!mesure) return;
    const passe = Date.now() - mesure.debut;
    if (passe >= mesure.duree) return finirMesure();
    $("mesure-texte").textContent = "Restez immobile, ciel dégagé. " + fr(Math.floor(passe / 1000), 0) + " s sur " +
      fr(mesure.duree / 1000, 0) + ", " + mesure.liste.length + " mesures reçues.";
    $("mesure-barre").hidden = false;
    $("mesure-barre").value = (100 * passe) / mesure.duree;
    $("mesure-enregistrer").hidden = true;
    $("mesure-fermer").textContent = "Annuler";
  }

  function finirMesure() {
    const r = Geo.moyenne(mesure.liste);
    arreterMesure();
    resultat = Object.assign(r, { t: Date.now() });
    afficherResultat();
    afficher();
  }

  function arreterMesure() {
    mesure = null;
    veille.eteindre("mesure");
  }

  function afficherResultat() {
    if (!resultat) return;
    const r = resultat;
    $("mesure").hidden = false;
    $("mesure-barre").hidden = true;
    $("mesure-fermer").textContent = "Fermer";
    $("mesure-enregistrer").hidden = !r.ok;
    if (!r.ok) {
      $("mesure-texte").textContent = "Mesure refusée : " + r.retenues + " mesures valables sur " + r.total +
        ", il en faut au moins " + Geo.MIN_RETENUES + ". Placez-vous à ciel ouvert et recommencez.";
      return;
    }
    const l = Geo.versLambert(r.lat, r.lon, reglages.zone), h = altitude(r);
    $("mesure-texte").textContent = "X " + metres(l.x, 1) + ", Y " + metres(l.y, 1) + ", Z " + metres(h.z, 1) + ". " +
      r.retenues + " mesures retenues sur " + r.total + ". Dispersion " + metres(r.dispersion, 1) +
      ". Précision du GPS " + plusMoins(r.acc) + ", de Z " + plusMoins(h.prec === null ? NaN : h.prec) + "." +
      (r.dispersion > Math.max(5, r.acc * 0.9) ? " Dispersion forte : vous avez bougé ou le signal est perturbé." : "");
  }

  function fermerMesure() {
    if (mesure) arreterMesure();
    resultat = null;
    $("mesure").hidden = true;
    afficher();
  }

  /* ---------- 10. Calage de l'altitude sur un repère NGM ---------- */

  let calageEnCours = null;

  function afficherCalage() {
    $("calage-etat").textContent = calage
      ? "Correction " + signe(calage.correction, 1) + " m, faite le " + dateFr(calage.date) + " à « " + calage.lieu +
        " » (" + fr(calage.lat, 5) + "° ; " + fr(calage.lon, 5) + "°), altitude connue " + metres(calage.altitude, 2) + ", à " + plusMoins(calage.prec) + " près."
      : "Aucun calage enregistré. Z est l'altitude brute de l'iPhone.";
    $("calage-supprimer").hidden = !calage;
    const m = fraiche();
    $("calage-ouvrir").disabled = !m || !Number.isFinite(m.alt);
  }

  function ouvrirCalage() {
    const m = fraiche();
    if (!m || !Number.isFinite(m.alt)) return;
    // Moyenne des 30 dernières secondes si possible, sinon la mesure du moment.
    const r = Geo.moyenne(recentes), moyen = r.ok && Number.isFinite(r.alt);
    calageEnCours = moyen ? r : m;
    $("calage-mesure").textContent = "Altitude de l'iPhone : " + metres(calageEnCours.alt, 1) + ", " + plusMoins(calageEnCours.altAcc) +
      (moyen ? " (moyenne de " + r.retenues + " mesures)." : " (une seule mesure : attendez 30 s pour une moyenne).");
    $("calage-lieu").value = "";
    $("calage-altitude").value = "";
    erreurFiche("calage-erreur", "");
    $("calage").showModal();
  }

  // Accepte « 84,25 », « 84.25 » et « 1 084,25 ».
  function lireNombre(t) {
    const s = String(t).replace(/[\s\u00A0\u202F]/g, "").replace(",", ".").replace(/m$/i, "");
    return /^[+-]?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }

  function validerCalage() {
    const connue = lireNombre($("calage-altitude").value), lieu = $("calage-lieu").value.trim();
    if (!Number.isFinite(connue) || connue < -100 || connue > 4200)
      return erreurFiche("calage-erreur", "Saisissez une altitude en mètres, entre -100 et 4 200.");
    if (!lieu) return erreurFiche("calage-erreur", "Indiquez le nom ou le lieu du repère.");
    const m = calageEnCours, corr = connue - m.alt;
    if (Math.abs(corr) > 60 && !confirm("La correction serait de " + signe(corr, 0) + " m, ce qui est très grand. L'altitude saisie est-elle juste ?")) return;
    const nouveau = { correction: corr, date: Date.now(), lieu, lat: m.lat, lon: m.lon, prec: m.altAcc, altitude: connue };
    if (!garder("calage", nouveau)) return erreurFiche("calage-erreur", "L'iPhone a refusé d'enregistrer le calage.");
    calage = nouveau;
    $("calage").close();
    afficher();
    afficherResultat();
  }

  function supprimerCalage() {
    if (!confirm("Supprimer le calage de l'altitude ?")) return;
    if (!garder("calage", null)) return;
    calage = null;
    afficher();
    afficherResultat();
  }

  /* ---------- 11. Points ---------- */

  let fiche = null; // point en cours de saisie

  // Fige la mesure au moment de l'appui, avant la saisie du nom.
  function figer(m, moyenneDe) {
    const l = Geo.versLambert(m.lat, m.lon, reglages.zone), h = altitude(m);
    return {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      nom: "", type: TYPES[0], note: "", date: m.t, zone: reglages.zone,
      x: l.x, y: l.y, z: h.z, refZ: h.z === null ? null : h.ref, corrZ: h.corr,
      acc: m.acc, accZ: h.prec, lat: m.lat, lon: m.lon,
      retenues: moyenneDe ? m.retenues : null, dispersion: moyenneDe ? m.dispersion : null,
    };
  }

  function ouvrirFiche(p, nouveau, source) {
    fiche = { p, nouveau };
    $("fiche-titre").textContent = nouveau ? "Nouveau point" : "Modifier le point";
    $("fiche-mesure").textContent = resume(p);
    alertes($("fiche-alertes"), source ? avertir(source) : []);
    $("fiche-nom").value = p.nom || "Point " + (points.length + 1);
    $("fiche-type").value = p.type;
    $("fiche-note").value = p.note;
    erreurFiche("fiche-erreur", "");
    $("fiche").showModal();
  }

  const resume = (p) => "X " + metres(p.x, 1) + ", Y " + metres(p.y, 1) + ", Z " + metres(p.z, 1) +
    ". GPS " + plusMoins(p.acc) + (p.retenues ? ", moyenne de " + p.retenues + " mesures" : "") + ". " + nomZone(p.zone) + ".";

  function validerFiche() {
    const nom = $("fiche-nom").value.trim();
    if (!nom) return erreurFiche("fiche-erreur", "Donnez un nom au point.");
    const p = Object.assign({}, fiche.p, { nom, type: $("fiche-type").value, note: $("fiche-note").value.trim() });
    const suite = fiche.nouveau ? [...points, p] : points.map((q) => (q.id === p.id ? p : q));
    if (!garder("points", suite)) return erreurFiche("fiche-erreur", "L'iPhone a refusé d'enregistrer ce point : il n'est pas gardé.");
    points = suite;
    $("fiche").close();
    if (fiche.nouveau) { fermerMesure(); bandeau("Point « " + nom + " » enregistré.", false); }
    fiche = null;
    afficherPoints();
  }

  function supprimerPoint(p) {
    if (!confirm("Supprimer « " + p.nom + " » ? Cette action est définitive.")) return;
    const suite = points.filter((q) => q.id !== p.id);
    if (!garder("points", suite)) return;
    points = suite;
    afficherPoints();
  }

  const nb = (v, d) => (Number.isFinite(v) ? v.toFixed(d).replace(".", ",") : ABSENT);
  function texteACopier(p) {
    return p.nom + " (" + p.type + ")\nX = " + nb(p.x, 2) + "\nY = " + nb(p.y, 2) + "\nZ = " + nb(p.z, 2) +
      "\nLambert " + nomZone(p.zone) + "\nPrécision du GPS : ± " + nb(p.acc, 1) + " m\n" + dateFr(p.date) + (p.note ? "\n" + p.note : "");
  }

  async function copier(texte, b) {
    let ok = false;
    try { await navigator.clipboard.writeText(texte); ok = true; }
    catch (e) { bandeau("La copie a échoué. Recommencez.", true); }
    if (ok) { const t = b.textContent; b.textContent = "Copié"; setTimeout(() => { b.textContent = t; }, 1500); }
  }

  function afficherPoints() {
    $("points-resume").textContent = points.length
      ? points.length + (points.length > 1 ? " points gardés dans cet iPhone." : " point gardé dans cet iPhone.") +
        (surIOS && !installee ? " Hors de l'écran d'accueil, Safari peut les effacer après 7 jours sans visite : exportez-les." : "")
      : "Aucun point. Enregistrez-en un depuis l'écran Position.";
    $("exporter-points").disabled = !points.length;
    $("points-liste").replaceChildren(...[...points].reverse().map((p) => {
      const li = creer("li");
      li.append(creer("h2", p.nom), creer("p", p.type + ", " + dateFr(p.date)),
        creer("p", "X " + metres(p.x, 1) + "\u2003Y " + metres(p.y, 1) + "\u2003Z " + metres(p.z, 1), "xyz"),
        creer("p", "GPS " + plusMoins(p.acc) + (p.retenues ? ", moyenne de " + p.retenues + " mesures" : ", mesure unique") + ". " + nomZone(p.zone) + "."));
      if (p.note) li.append(creer("p", p.note));
      const bs = creer("div", undefined, "boutons");
      const bc = bouton("Copier", () => copier(texteACopier(p), bc));
      bs.append(bc, bouton("Modifier", () => ouvrirFiche(p, false)), bouton("Supprimer", () => supprimerPoint(p)));
      li.append(bs);
      return li;
    }));
  }

  /* ---------- 12. Exports ---------- */

  const deux = (n) => String(n).padStart(2, "0");
  function jour(t) { const d = new Date(t); return deux(d.getDate()) + "/" + deux(d.getMonth() + 1) + "/" + d.getFullYear(); }
  function heure(t) { const d = new Date(t); return deux(d.getHours()) + ":" + deux(d.getMinutes()) + ":" + deux(d.getSeconds()); }
  function horodatage() { const d = new Date(); return d.getFullYear() + "-" + deux(d.getMonth() + 1) + "-" + deux(d.getDate()) + "_" + deux(d.getHours()) + "h" + deux(d.getMinutes()); }

  function csvPoints(liste) {
    const n = Geo.nombreCsv, t = Geo.texteCsv;
    const lignes = [["Nom", "Type d'ouvrage", "X (m)", "Y (m)", "Z (m)", "Référence de Z", "Précision GPS (m)", "Erreur Lambert probable (m)",
      "Précision Z (m)", "Zone Lambert", "Code EPSG", "Latitude WGS84", "Longitude WGS84", "Date", "Heure", "Mesures retenues",
      "Dispersion (m)", "Correction NGM (m)", "Note"]];
    for (const p of liste) lignes.push([t(p.nom), t(p.type), n(p.x, 2), n(p.y, 2), n(p.z, 2), t(p.refZ || ABSENT), n(p.acc, 1),
      n(Geo.erreurTotale(p.acc), 1), n(p.accZ, 1), t(Geo.ZONES[p.zone].nom), p.zone, n(p.lat, 7), n(p.lon, 7), jour(p.date), heure(p.date),
      p.retenues || 1, p.retenues ? n(p.dispersion, 2) : "", Number.isFinite(p.corrZ) ? n(p.corrZ, 2) : "", t(p.note)]);
    return Geo.csv(lignes);
  }

  // Ouvre la feuille de partage de l'iPhone (Fichiers, Mail, WhatsApp...). C'est l'utilisateur qui choisit la destination.
  async function partager(nom, type, contenu) {
    const f = new File([contenu], nom, { type });
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f] }); return true; }
      catch (e) { if (e.name === "AbortError") return false; }
    }
    const a = creer("a"), u = URL.createObjectURL(f);
    a.href = u; a.download = nom;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60e3);
    return true;
  }

  /* ---------- 13. Écrans, installation, hors ligne ---------- */

  function montrer(nom) {
    for (const e of ["position", "points", "trace"]) {
      $("ecran-" + e).hidden = e !== nom;
      if ($("actions-" + e)) $("actions-" + e).hidden = e !== nom;
      if (e === nom) $("onglet-" + e).setAttribute("aria-current", "page");
      else $("onglet-" + e).removeAttribute("aria-current");
    }
    bandeau("", false);
    window.scrollTo(0, 0);
  }

  const installee = navigator.standalone === true ||
    (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches);

  async function verifierInstallation() {
    let horsLigne = false;
    try {
      if ("serviceWorker" in navigator) {
        // Une première page n'est pas pilotée par le service worker : seule sa prise de contrôle compte.
        const mise = !!navigator.serviceWorker.controller;
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          if (mise) bandeau("Nouvelle version prête. Fermez puis rouvrez l'application quand vous aurez fini.", false);
        });
        await navigator.serviceWorker.register("sw.js");
        await navigator.serviceWorker.ready;
        horsLigne = !!(await caches.match("index.html"));
      }
    } catch (e) { horsLigne = false; }
    if (installee && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    $("etat-installation").textContent = (horsLigne ? "Hors ligne : prête, l'application s'ouvre sans réseau." : "Hors ligne : pas encore prête. Rouvrez l'application avec du réseau.") +
      (installee ? " Installée sur l'écran d'accueil." : " Ouverte dans le navigateur, non installée.");
  }

  function preparer() {
    for (const c of Object.keys(Geo.ZONES)) { const o = creer("option", nomZone(c)); o.value = c; $("zone").append(o); }
    for (const t of TYPES) { const o = creer("option", t); o.value = t; $("fiche-type").append(o); }
    $("zone").value = reglages.zone;
    $("duree").value = String(reglages.duree);
    $("version").textContent = "Version " + VERSION;

    const clic = (id, f) => $(id).addEventListener("click", f);
    clic("demarrer", () => { if (suivi === null || muet()) demarrerGps(); else demarrerBoussole(); afficher(); });
    clic("activer-boussole", () => demarrerBoussole());
    $("diagnostic").addEventListener("toggle", async () => { if ($("diagnostic").open) { await lirePermission(); afficherDiagnostic(); } });
    clic("diagnostic-copier", async () => { await lirePermission(); await copier(texteDiagnostic(), $("diagnostic-copier")); });
    clic("bandeau-fermer", () => bandeau("", false));
    clic("conseil-fermer", () => { $("conseil").hidden = true; Memoire.ecrire("conseil-lu", true); });
    $("aide-installee").hidden = !installee;
    $("aide-navigateur").hidden = !surIOS || installee; // une page ne peut pas savoir si elle est dans Safari ou dans une autre application
    $("zone").addEventListener("change", () => choisirZone($("zone").value));
    clic("changer-zone", () => { const z = position && Geo.zoneConseillee(position.lat, position.lon); if (z) choisirZone(z); });
    for (const n of Object.keys(NORDS)) clic("nord-" + n, () => { reglages.nord = n; garder("reglages", reglages); afficherBoussole(); });
    $("duree").addEventListener("change", () => { reglages.duree = Number($("duree").value); garder("reglages", reglages); });
    clic("mesurer", commencerMesure);
    clic("mesure-fermer", fermerMesure);
    clic("mesure-enregistrer", () => { if (resultat && resultat.ok) ouvrirFiche(figer(resultat, true), true, resultat); });
    clic("enregistrer", () => { const m = fraiche(); if (m) ouvrirFiche(figer(m, false), true, m); });
    clic("fiche-valider", validerFiche);
    clic("fiche-annuler", () => $("fiche").close());
    clic("calage-ouvrir", ouvrirCalage);
    clic("calage-supprimer", supprimerCalage);
    clic("calage-valider", validerCalage);
    clic("calage-annuler", () => $("calage").close());
    clic("exporter-points", () => partager("points_lambert_" + horodatage() + ".csv", "text/csv", csvPoints(points)));
    for (const e of ["position", "points", "trace"]) clic("onglet-" + e, () => montrer(e));

    // Au retour dans l'application, iOS peut avoir gelé le GPS : on relance le suivi.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") {
        if (mesure) { fermerMesure(); bandeau("Mesure précise annulée : l'application a quitté l'écran.", true); }
        return;
      }
      // Une question encore affichée ne doit pas être annulée par une nouvelle demande.
      if (suivi !== null && journal.repondu) demarrerGps();
      veille.allumer();
      afficher();
    });
    window.addEventListener("storage", () => { points = Memoire.lire("points", []); afficherPoints(); });
    setInterval(() => { afficherMesure(); afficher(); }, 1000);

    montrer("position");
    afficher();
    afficherPoints();
    $("conseil").hidden = !surIOS || installee || Memoire.lire("conseil-lu", false);
    verifierInstallation();
  }

  preparer();

  // Ce que trace.js et sauvegarde.js utilisent.
  window.App = {
    $, ABSENT, fr, metres, plusMoins, dateFr, nomZone, creer, bouton, alertes, bandeau, erreurFiche, Memoire, garder,
    reglages, altitude, auditeurs, affichable, veille, partager, jour, heure, horodatage, choisirZone, installee,
    gpsActif: () => suivi !== null,
    demarrer: () => { demarrerGps(); afficher(); },
    lirePoints: () => points,
    lireCalage: () => calage,
    recharger() { points = Memoire.lire("points", []); calage = Memoire.lire("calage", null); afficherPoints(); afficher(); },
  };
})();
