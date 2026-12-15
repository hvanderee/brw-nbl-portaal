/* Centrale configuratie — hier pas je verbindingsgegevens/constanten aan. */
window.NBL_CONFIG = {
  SUPABASE_URL: 'https://sxvzpusyxqxectkpavom.supabase.co',
  SUPABASE_KEY: 'sb_publishable_9F64TxY-nkfwNr3YAZxWfQ_ah9aDwsP',
  // Publieke VAPID-sleutel voor web push (de private sleutel staat als secret in Supabase).
  VAPID_PUBLIC: 'BJxY2rQQ-nZ7kBCYmSNcDzPcg1t6PM9IXyHiAX2BySNuk7XVOTGNltWaieoME_qdy8zOPi4OtqZEobHOl5Gcquc',
  // Kwalificaties: [kolomnaam in de database, label op het scherm]
  KWALS: [
    ['bevelvoerder',  'Bevelvoerder'],
    ['chauffeur_ts',  'Chauffeur TS'],
    ['manschap',      'Manschap'],
    ['chauffeur_veb', 'Chauffeur VEB'],
    ['verkenner_veb', 'Verkenner VEB'],
    ['asp_manschap',  'Asp. manschap'],
    ['oefenleider',   'Oefenleider'],
    ['wedstrijdploeg','Wedstrijdploeg'],
    ['nieuwsbeheer',  'Nieuwsbeheer'],
    ['wedstrijdbeheer','Wedstrijdbeheer'],
  ],
};
