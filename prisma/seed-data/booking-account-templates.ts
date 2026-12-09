import type { BookingAccountType } from "../../generated/prisma/enums";

// Standard chart of accounts (booking account templates) for a fresh database.
// Personal accounts such as individual banks are not templates: users create
// them below the templates in their own account tree.
export type TemplateSeed = {
  name: string;
  type: BookingAccountType;
  description?: string;
  position?: number;
  isPostable?: boolean;
  allowsCustomChildren?: boolean;
  // Children inherit the parent's type.
  children?: Omit<TemplateSeed, "type">[];
};

export const bookingAccountTemplates: TemplateSeed[] = [
  // Balance Sheet
  // Liquide Mittel
  {
    name: "Girokonten",
    type: "LIQUID_ASSETS",
    description: "Ein Bucket je Konto",
    allowsCustomChildren: true,
  },
  { name: "Tagesgeldkonten", type: "LIQUID_ASSETS", allowsCustomChildren: true },
  {
    name: "Festgeldkonten",
    type: "LIQUID_ASSETS",
    description: "Laufzeit bis etwa ein Jahr",
    allowsCustomChildren: true,
  },
  {
    name: "Bargeldbestände",
    type: "LIQUID_ASSETS",
    description: "Geldbörse, Haushaltskasse, Fremdwährung in bar",
    allowsCustomChildren: true,
  },
  {
    name: "Zahlungsdienstkonten",
    type: "LIQUID_ASSETS",
    description: "PayPal, Wise, Revolut",
    allowsCustomChildren: true,
  },
  {
    name: "Prepaid-Guthaben",
    type: "LIQUID_ASSETS",
    description: "Prepaid-Kreditkarten, Guthaben auf Bezahlkarten",
    allowsCustomChildren: true,
  },
  {
    name: "Gutscheine & Guthabenkarten",
    type: "LIQUID_ASSETS",
    description: "Geschenkkarten, Händlerguthaben",
    allowsCustomChildren: true,
  },

  // Forderungen
  {
    name: "Forderungen gegenüber Personen und Unternehmen",
    type: "RECEIVABLES",
    description: "Ausgelegtes Geld, Erstattungen z. B. vom Arbeitgeber; Person oder Unternehmen als Partner an der Buchungszeile",
    allowsCustomChildren: true,
  },
  {
    name: "Vergebene Privatdarlehen",
    type: "RECEIVABLES",
    description: "Darlehen an Familie oder Freunde; Zinsen unter Kapitalvermögen",
    allowsCustomChildren: true,
  },
  {
    name: "Erstattungsansprüche",
    type: "RECEIVABLES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Erstattungen Krankenversicherung",
        description: "Eingereichte Arzt- und Apothekenrechnungen",
      },
      { name: "Erstattungen Arbeitgeber", description: "Reisekosten, Auslagen" },
      { name: "Erstattungen Versicherungsschäden" },
      { name: "Rückerstattungen Händler", description: "Retouren, Stornos, Reklamationen" },
    ],
  },
  {
    name: "Steuererstattungsansprüche",
    type: "RECEIVABLES",
    description: "Erwartete Erstattung laut Erklärung oder Bescheid",
  },
  {
    name: "Ausstehende Einnahmen",
    type: "RECEIVABLES",
    description: "Verdient, aber noch nicht eingegangen: Gehalt, Miete, Dividende",
  },
  {
    name: "Geleistete Kautionen",
    type: "RECEIVABLES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Geleistete Mietkautionen" },
      { name: "Sonstige Kautionen & Pfand" },
    ],
  },

  // Rechnungsabgrenzung
  {
    name: "Geleistete Anzahlungen",
    type: "PREPAYMENTS",
    description: "Reisen, Bestellungen, Handwerker; bei Leistung auf das Ausgabenkonto umbuchen",
    allowsCustomChildren: true,
  },
  {
    name: "Vorausbezahlte Beiträge",
    type: "PREPAYMENTS",
    description: "Jahresbeiträge für Versicherungen, Abos und Mitgliedschaften, die über die Monate verteilt werden",
    allowsCustomChildren: true,
  },

  // Sonstiges Umlaufvermögen
  {
    name: "Geldtransit",
    type: "OTHER_CURRENT_ASSETS",
    description: "Verrechnung von Umbuchungen zwischen eigenen Konten, solange erst eine Seite importiert ist",
  },
  {
    name: "Ungeklärte Zahlungen",
    type: "OTHER_CURRENT_ASSETS",
    description: "Zwischenkonto, solange das richtige Gegenkonto noch offen ist; regelmäßig leeren",
  },

  // Anlagevermögen
  {
    name: "Wertpapierdepots",
    type: "NON_CURRENT_ASSETS",
    description: "Ein Konto je Depot; später mit Stückzahlen und Kursen",
    allowsCustomChildren: true,
  },
  {
    name: "Kryptowährungen",
    type: "NON_CURRENT_ASSETS",
    description: "Ein Konto je Wallet oder Börse",
    allowsCustomChildren: true,
  },
  {
    name: "Edelmetalle",
    type: "NON_CURRENT_ASSETS",
    description: "Physisches Gold und Silber",
    allowsCustomChildren: true,
  },
  {
    name: "Sparverträge",
    type: "NON_CURRENT_ASSETS",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Bausparverträge", allowsCustomChildren: true },
      {
        name: "Langfristige Sparverträge",
        description: "Sparbriefe, Banksparpläne, Festgeld über ein Jahr",
        allowsCustomChildren: true,
      },
    ],
  },
  {
    name: "Altersvorsorge",
    type: "NON_CURRENT_ASSETS",
    description: "Mit Rückkaufswert oder Vertragsguthaben laut Standmitteilung; gesetzliche Rentenansprüche werden nicht bilanziert",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Private Rentenversicherungen", allowsCustomChildren: true },
      { name: "Kapitallebensversicherungen", allowsCustomChildren: true },
      {
        name: "Betriebliche Altersvorsorge",
        description: "Direktversicherung, Pensionskasse, Pensionsfonds",
        allowsCustomChildren: true,
      },
      { name: "Riester-Verträge", allowsCustomChildren: true },
      {
        name: "Rürup-Verträge",
        description: "Nicht kündbar und nicht beleihbar; das Vertragsguthaben ist nur ein Näherungswert",
        allowsCustomChildren: true,
      },
    ],
  },
  {
    name: "Immobilien",
    type: "NON_CURRENT_ASSETS",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Selbstgenutzte Immobilien",
        description: "Anschaffungskosten inklusive Nebenkosten",
        allowsCustomChildren: true,
      },
      {
        name: "Vermietete Immobilien",
        description: "Gebäudeanteil wird abgeschrieben, Grund und Boden nicht",
        allowsCustomChildren: true,
      },
      {
        name: "Anteil Instandhaltungsrücklage",
        description: "Angesparter Anteil an der WEG-Rücklage",
      },
    ],
  },
  {
    name: "Fahrzeuge",
    type: "NON_CURRENT_ASSETS",
    description: "Über die Nutzungsdauer abschreiben",
    allowsCustomChildren: true,
  },
  {
    name: "Beteiligungen",
    type: "NON_CURRENT_ASSETS",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Unternehmensbeteiligungen",
        description: "GmbH- oder Kommanditanteile",
        allowsCustomChildren: true,
      },
      { name: "Crowdinvesting & P2P-Kredite", allowsCustomChildren: true },
      {
        name: "Genossenschaftsanteile",
        description: "Bank-, Wohnungs-, Energiegenossenschaften",
        allowsCustomChildren: true,
      },
    ],
  },
  {
    name: "Wertgegenstände",
    type: "NON_CURRENT_ASSETS",
    description: "Schmuck, Kunst, Sammlungen von nennenswertem Wert; üblicher Hausrat wird nicht aktiviert",
    allowsCustomChildren: true,
  },

  // Verbindlichkeiten
  {
    name: "Kurzfristige Verbindlichkeiten",
    type: "LIABILITIES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Kreditkarten",
        description: "Ein Konto je Karte; Saldo bis zur Abrechnung",
        allowsCustomChildren: true,
      },
      {
        name: "Verbindlichkeiten gegenüber Personen und Unternehmen",
        description: "Person oder Unternehmen als Partner an der Buchungszeile",
        allowsCustomChildren: true,
      },
      { name: "Offene Rechnungen", description: "Erhaltene, noch nicht bezahlte Rechnungen" },
      {
        name: "Erhaltene Anzahlungen",
        description: "Geld, das vor dem Leistungsdatum eingegangen ist, z. B. im Voraus erhaltene Miete",
      },
      { name: "Steuerschulden", description: "Festgesetzte, noch nicht bezahlte Steuern" },
      {
        name: "Erwartete Nachzahlungen",
        description: "Rückstellungen, z. B. für Nebenkosten- oder Steuernachzahlungen, deren Höhe noch nicht feststeht",
      },
    ],
  },
  {
    name: "Kredite",
    type: "LIABILITIES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Immobilienkredite", allowsCustomChildren: true },
      {
        name: "Ratenkredite",
        description: "Auto- und Konsumentenkredite",
        allowsCustomChildren: true,
      },
      { name: "Bauspardarlehen", allowsCustomChildren: true },
      { name: "Studienkredite & BAföG-Darlehen", allowsCustomChildren: true },
      {
        name: "Erhaltene Privatdarlehen",
        description: "Von Familie oder Freunden",
        allowsCustomChildren: true,
      },
    ],
  },
  {
    name: "Erhaltene Mietkautionen",
    type: "LIABILITIES",
    description: "Kautionen der Mieter, bis zum Auszug geschuldet",
    allowsCustomChildren: true,
  },

  // Eigenkapital
  {
    name: "Anfangsbestand",
    type: "EQUITY",
    description: "Gegenkonto für alle Eröffnungssalden beim Start",
  },
  {
    name: "Bewertungsänderungen",
    type: "EQUITY",
    description: "Gegenkonto für Marktwertanpassungen von Depot, Krypto oder Immobilie, solange nichts verkauft ist",
  },

  // Income Statement
  // Einnahmen
  {
    name: "Nichtselbständige Arbeit",
    type: "INCOME",
    description: "Anlage N, § 19 EStG",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Gehalt & Lohn",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          {
            name: "Grundgehalt",
            description: "Bruttobetrag laut Lohnabrechnung; Abzüge über Steuern & Abgaben",
          },
          {
            name: "Überstunden & Zuschläge",
            description: "Mehrarbeit, Nacht-, Sonn- und Feiertagszuschläge",
          },
          { name: "Provisionen" },
          { name: "Bonus & Tantieme" },
          { name: "Urlaubs- & Weihnachtsgeld" },
          { name: "Abfindungen" },
        ],
      },
      {
        name: "Arbeitgeberleistungen",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          {
            name: "Sachbezüge & geldwerter Vorteil",
            description: "Dienstwagen, Jobrad, Sachgutscheine; Gegenbuchung auf dem passenden Ausgabenkonto",
          },
          { name: "Vermögenswirksame Leistungen" },
          {
            name: "Arbeitgeberzuschuss Altersvorsorge",
            description: "Zuschuss zur betrieblichen Altersvorsorge",
          },
          { name: "Fahrtkosten- & Essenszuschüsse" },
        ],
      },
      {
        name: "Versorgungsbezüge",
        description: "Pensionen und Betriebsrenten aus Direktzusage oder Unterstützungskasse",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Beamtenpension" },
          { name: "Betriebsrente Direktzusage" },
        ],
      },
      {
        name: "Minijob & Aushilfslohn",
        description: "Meist pauschal versteuert, taucht dann nicht in der Erklärung auf",
      },
    ],
  },
  {
    name: "Selbständige Arbeit",
    type: "INCOME",
    description: "Anlage S, § 18 EStG: freiberufliche und sonstige selbständige Tätigkeit",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Honorare freiberuflich" },
      { name: "Honorare Nebentätigkeit" },
      {
        name: "Aufwandsentschädigungen",
        description: "Übungsleiter- und Ehrenamtspauschale; bis zum Freibetrag steuerfrei",
      },
    ],
  },
  {
    name: "Gewerbebetrieb",
    type: "INCOME",
    description: "Anlage G, § 15 EStG",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Umsätze Kleingewerbe" },
      {
        name: "Einspeisevergütung Photovoltaik",
        description: "Kleine Anlagen sind oft steuerfrei (§ 3 Nr. 72 EStG)",
      },
      { name: "Gewinnanteile Personengesellschaften" },
    ],
  },
  {
    name: "Land- und Forstwirtschaft",
    type: "INCOME",
    description: "Anlage L, § 13 EStG; im Privathaushalt selten, bei Bedarf Unterkonten anlegen",
    allowsCustomChildren: true,
  },
  {
    name: "Kapitalvermögen",
    type: "INCOME",
    description: "Anlage KAP, § 20 EStG",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Zinserträge",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Zinsen Bankguthaben", description: "Tagesgeld, Festgeld, Girokonto" },
          { name: "Zinsen Anleihen" },
          { name: "Zinserträge Privatdarlehen", description: "Zinsen aus Darlehen an Personen" },
          { name: "Erstattungszinsen Finanzamt", description: "Zinsen auf Steuererstattungen" },
        ],
      },
      {
        name: "Dividenden & Ausschüttungen",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Dividenden" },
          { name: "Fondsausschüttungen" },
        ],
      },
      { name: "Kursgewinne Wertpapiere", description: "Aktien, ETFs, Fonds, Anleihen, Derivate" },
      { name: "Crowdinvesting & P2P-Erträge" },
    ],
  },
  {
    name: "Vermietung & Verpachtung",
    type: "INCOME",
    description: "Anlage V, § 21 EStG",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Mieteinnahmen Kaltmiete" },
      {
        name: "Umlagen von Mietern",
        description: "Nebenkostenvorauszahlungen und -nachzahlungen der Mieter",
      },
      { name: "Sonstige Mieteinnahmen", description: "Stellplätze, Garagen, Untervermietung" },
    ],
  },
  {
    name: "Sonstige Einkünfte",
    type: "INCOME",
    description: "Anlagen R und SO, §§ 22 und 23 EStG",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Renten",
        description: "Anlage R",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Gesetzliche Rente" },
          { name: "Private Rente" },
          { name: "Betriebsrente Direktversicherung & Pensionskasse" },
        ],
      },
      {
        name: "Unterhalt Realsplitting",
        description: "Nur steuerpflichtig, wenn der Zahler den Unterhalt als Sonderausgabe abzieht",
      },
      {
        name: "Private Veräußerungsgeschäfte",
        description: "§ 23 EStG; Gewinne innerhalb der Haltefrist steuerpflichtig",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          {
            name: "Kursgewinne Kryptowährungen",
            description: "Nach einem Jahr Haltedauer in der Regel steuerfrei",
          },
          {
            name: "Kursgewinne Edelmetalle",
            description: "Physisches Gold und Silber; nach einem Jahr in der Regel steuerfrei",
          },
          {
            name: "Veräußerungsgewinne Immobilien",
            description: "Innerhalb von zehn Jahren steuerpflichtig, außer bei Eigennutzung",
          },
        ],
      },
      {
        name: "Gelegentliche Leistungen",
        description: "§ 22 Nr. 3 EStG, z. B. Vermittlungsprovisionen; Freigrenze beachten",
      },
    ],
  },
  {
    name: "Steuerfreie & nicht steuerbare Einnahmen",
    type: "INCOME",
    description: "Keine Einkunftsart; nicht in der Einkommensteuererklärung, außer beim Progressionsvorbehalt",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Lohnersatzleistungen",
        description: "Steuerfrei, aber Progressionsvorbehalt: in der Erklärung angeben",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Krankengeld" },
          { name: "Elterngeld" },
          { name: "Arbeitslosengeld" },
          { name: "Kurzarbeitergeld" },
        ],
      },
      {
        name: "Familienleistungen",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Kindergeld" },
          { name: "Unterhalt erhalten", description: "Ohne Realsplitting" },
        ],
      },
      {
        name: "Sozialleistungen",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Wohngeld" },
          { name: "BAföG" },
          { name: "Bürgergeld" },
          { name: "Sonstige staatliche Leistungen" },
        ],
      },
      {
        name: "Geschenke & Erbschaften",
        description: "Unterliegen gegebenenfalls der Erbschaft- und Schenkungsteuer",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Erhaltene Geldgeschenke" },
          { name: "Erbschaften" },
        ],
      },
      {
        name: "Verkaufserlöse privat",
        description: "Gebrauchsgegenstände über Kleinanzeigen oder Flohmarkt; Verkauf von Anlagevermögen läuft über das Vermögenskonto",
      },
      { name: "Cashback & Prämien", description: "Bonusprogramme, Kontowechsel- und Werbeprämien" },
      { name: "Gewinne & Preisgelder", description: "Lotterie, Gewinnspiele" },
      { name: "Übrige Einnahmen", allowsCustomChildren: true },
    ],
  },

  // Ausgaben
  {
    name: "Wohnen",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Miete",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Kaltmiete" },
          { name: "Nebenkostenvorauszahlung" },
          {
            name: "Nebenkostenabrechnung",
            description: "Nach- und Rückzahlungen aus der Jahresabrechnung",
          },
          { name: "Stellplatz & Garage" },
        ],
      },
      {
        name: "Wohneigentum",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          {
            name: "Hausgeld",
            description: "WEG-Hausgeld ohne Zuführung zur Instandhaltungsrücklage",
          },
          { name: "Instandhaltung & Reparaturen" },
          { name: "Schornsteinfeger & Wartung" },
        ],
      },
      {
        name: "Energie & Wasser",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Strom" },
          { name: "Gas & Fernwärme" },
          { name: "Heizöl & Pellets" },
          { name: "Wasser & Abwasser" },
        ],
      },
      {
        name: "Haushalt & Einrichtung",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Möbel" },
          { name: "Haushaltsgeräte" },
          { name: "Haushaltswaren & Deko" },
          { name: "Garten & Pflanzen" },
          {
            name: "Haushaltshilfe & Dienstleistungen",
            description: "Reinigung, Handwerker-Kleinaufträge",
          },
        ],
      },
      { name: "Rundfunkbeitrag" },
    ],
  },
  {
    name: "Lebensmittel & Gastronomie",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Lebensmittel",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Supermarkt" },
          { name: "Bäckerei & Wochenmarkt" },
          { name: "Getränke" },
        ],
      },
      {
        name: "Gastronomie",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Restaurant" },
          { name: "Café & Bar" },
          { name: "Lieferdienste & Takeaway" },
          { name: "Kantine & Snacks" },
        ],
      },
    ],
  },
  {
    name: "Gesundheit & Körperpflege",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Gesundheit",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Arzt & Zuzahlungen" },
          { name: "Zahnarzt" },
          { name: "Apotheke & Medikamente" },
          { name: "Sehhilfen", description: "Brillen, Kontaktlinsen" },
          {
            name: "Therapie & Heilbehandlung",
            description: "Physiotherapie, Psychotherapie, Heilpraktiker",
          },
        ],
      },
      {
        name: "Körperpflege",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Drogerie" },
          { name: "Friseur" },
          { name: "Kosmetik & Wellness" },
        ],
      },
    ],
  },
  {
    name: "Kleidung & Schuhe",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Kleidung" },
      { name: "Schuhe" },
      { name: "Accessoires & Schmuck" },
      { name: "Reinigung & Änderungen" },
    ],
  },
  {
    name: "Mobilität",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Auto",
        description: "Alle Fahrzeugkosten inklusive Versicherung und Steuer",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Kraftstoff" },
          { name: "Ladestrom" },
          { name: "Wartung & Reparatur" },
          { name: "Reifen & Zubehör" },
          { name: "Kfz-Versicherung" },
          { name: "Kfz-Steuer" },
          { name: "TÜV & Zulassung" },
          { name: "Leasingraten" },
          { name: "Autowäsche & Pflege" },
        ],
      },
      {
        name: "Parken & Maut",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Parken" },
          { name: "Maut & Vignetten" },
        ],
      },
      {
        name: "Öffentlicher Verkehr",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "ÖPNV-Abos", description: "Deutschlandticket, Monatskarten" },
          { name: "Einzelfahrscheine" },
          { name: "Fernverkehr Bahn & Bus" },
        ],
      },
      { name: "Taxi & Ridesharing" },
      { name: "Carsharing & Mietwagen" },
      {
        name: "Fahrrad & Mikromobilität",
        description: "Reparatur, Zubehör, Bike- und E-Scooter-Sharing",
      },
      { name: "Flüge" },
    ],
  },
  {
    name: "Kommunikation & Medien",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Telekommunikation",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Mobilfunk" },
          { name: "Internet & Festnetz" },
        ],
      },
      {
        name: "Abonnements & Software",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Video-Streaming" },
          { name: "Musik & Hörbücher" },
          { name: "Software & Cloud-Dienste" },
          { name: "Zeitungen & Zeitschriften" },
        ],
      },
      { name: "Elektronik & Geräte", description: "Smartphone, Computer, Zubehör" },
    ],
  },
  {
    name: "Freizeit & Hobbys",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Sport & Fitness",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Fitnessstudio & Sportverein" },
          { name: "Sportausrüstung" },
          { name: "Kurse & Sportevents" },
        ],
      },
      {
        name: "Kultur & Unterhaltung",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Kino, Theater & Konzerte" },
          { name: "Museen & Ausstellungen" },
          { name: "Bücher" },
          { name: "Spiele" },
        ],
      },
      { name: "Ausgehen & Nachtleben" },
      { name: "Hobbys", allowsCustomChildren: true },
      {
        name: "Vereinsbeiträge",
        description: "Nicht gemeinnützige Vereine; Sportvereine unter Sport & Fitness",
      },
    ],
  },
  {
    name: "Urlaub & Reisen",
    type: "EXPENSES",
    description: "Nur, was sonst nirgends passt; die Reise selbst als Projekt erfassen",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Unterkunft" },
      { name: "Pauschalreisen" },
      { name: "Aktivitäten & Ausflüge" },
      { name: "Reisenebenkosten", description: "Visa, Gepäck, Impfungen, Roaming" },
    ],
  },
  {
    name: "Bildung & Beruf",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Aus- & Weiterbildung",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Studien- & Kursgebühren" },
          { name: "Fachliteratur" },
          { name: "Prüfungsgebühren" },
        ],
      },
      { name: "Arbeitsmittel", description: "Werkzeug, Arbeitskleidung, Büromaterial" },
      { name: "Berufsverbände & Gewerkschaft" },
      { name: "Bewerbungskosten" },
    ],
  },
  {
    name: "Kinder",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Kita & Betreuung" },
      { name: "Schule & Lernmaterial" },
      { name: "Taschengeld" },
      { name: "Spielzeug" },
      { name: "Kinderaktivitäten", description: "Vereine, Kurse, Freizeit" },
    ],
  },
  {
    name: "Haustiere",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Tierfutter" },
      { name: "Tierarzt" },
      { name: "Tierzubehör & Pflege" },
    ],
  },
  {
    name: "Versicherungen",
    type: "EXPENSES",
    description: "Fahrzeugversicherungen stehen unter Mobilität › Auto",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Privathaftpflicht" },
      { name: "Hausratversicherung" },
      { name: "Wohngebäudeversicherung" },
      { name: "Rechtsschutzversicherung" },
      { name: "Berufsunfähigkeitsversicherung" },
      { name: "Risikolebensversicherung" },
      { name: "Unfallversicherung" },
      {
        name: "Private Krankenversicherung",
        description: "Vollversicherung bei PKV-Mitgliedschaft",
      },
      {
        name: "Zusatzversicherungen Gesundheit",
        description: "Zahn, Brille, Krankenhaus, Pflegezusatz",
      },
      { name: "Tierversicherungen", description: "Tierhalterhaftpflicht, Tier-OP-Versicherung" },
      { name: "Reiseversicherungen" },
      { name: "Sonstige Versicherungen", allowsCustomChildren: true },
    ],
  },
  {
    name: "Steuern & Abgaben",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Einkommensteuer",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Lohnsteuer", description: "Einbehalt laut Lohnabrechnung" },
          { name: "Einkommensteuer-Vorauszahlungen" },
          {
            name: "Einkommensteuer-Abschlusszahlungen",
            description: "Nachzahlung im Soll, Erstattung im Haben laut Bescheid",
          },
        ],
      },
      { name: "Solidaritätszuschlag" },
      { name: "Kirchensteuer" },
      { name: "Kapitalertragsteuer" },
      {
        name: "Sozialversicherung",
        description: "Arbeitnehmeranteile laut Lohnabrechnung",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Rentenversicherung" },
          { name: "Gesetzliche Krankenversicherung" },
          { name: "Pflegeversicherung" },
          { name: "Arbeitslosenversicherung" },
        ],
      },
      { name: "Grundsteuer" },
      { name: "Grunderwerbsteuer" },
      { name: "Gebühren & Abgaben", description: "Hundesteuer, Behördengebühren, Bußgelder" },
    ],
  },
  {
    name: "Finanzkosten",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      {
        name: "Bankgebühren",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Kontoführungsgebühren" },
          { name: "Kreditkartengebühren" },
          { name: "Fremdwährungsgebühren" },
        ],
      },
      { name: "Depot- & Transaktionskosten" },
      {
        name: "Zinsaufwand",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Zinsen Immobilienkredit" },
          { name: "Zinsen Ratenkredit" },
          { name: "Dispo- & Kreditkartenzinsen" },
          { name: "Zinsen an Privatpersonen" },
        ],
      },
      {
        name: "Beratung & Verwaltung",
        isPostable: false,
        allowsCustomChildren: true,
        children: [
          { name: "Steuerberatung & Steuersoftware" },
          { name: "Rechtsberatung & Notar" },
        ],
      },
    ],
  },
  {
    name: "Geschenke & Spenden",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Geschenke an andere" },
      { name: "Einladungen & Bewirtung" },
      { name: "Spenden", description: "Steuerlich absetzbar, Zuwendungsbestätigung aufbewahren" },
      { name: "Unterhaltszahlungen" },
    ],
  },
  {
    name: "Abschreibungen",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Abschreibung Fahrzeuge" },
      { name: "Abschreibung Wertgegenstände" },
    ],
  },
  {
    name: "Verluste",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Forderungsausfälle" },
      { name: "Realisierte Kursverluste" },
      { name: "Ungeklärte Differenzen", description: "Kassen- und Abstimmungsdifferenzen" },
    ],
  },
  {
    name: "Sonstige Ausgaben",
    type: "EXPENSES",
    isPostable: false,
    allowsCustomChildren: true,
    children: [
      { name: "Übrige Ausgaben" },
    ],
  },
];
