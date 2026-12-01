// The #guidelines post. Edit the text here, then run /guidelines post again —
// it updates the existing message instead of posting a new one.
// {board} becomes a mention of the board role, {support} a link to the support channel.

const NIF_URL = 'https://www.idrettsforbundet.no/tema/retningslinjer/seksuell-trakassering-og-overgrep/';

const norwegian = {
  title: '📜 Retningslinjer',
  rules: [
    'Forhold deg til norsk lov.',
    'Ikke spam.',
    'Ingen bruk av NTNUI i brukernavn eller tittel, med mindre det refereres til lagnavn.',
    `Ingen seksuell trakassering eller uønsket seksuell oppmerksomhet. Vi refererer til [NIF sin definisjon av seksuell trakassering og overgrep](${NIF_URL}).`,
    'Ingen rasisme, transfobi, homofobi, antisemittisme, diskriminering eller andre hatytringer.',
    'Ingen personangrep, deling av personinformasjon eller stalking.',
    'Ingen deling av seksuelt eller annet ubehagelig innhold. *(Eksempler: mobbing, gore, unødvendig slemhet, vitsing om alvorlige temaer som f.eks. voldtekt og selvmord.)*',
    'Ingen reklamering eller promotering uten avtale med {board}. Dette gjelder også egne spørreundersøkelser.',
    'Ingen salg uten avtale med {board}.',
  ],
  sections: [
    {
      title: '⚖️ Konsekvenser',
      text:
        'Disse retningslinjene er generelle regler vi har for at alle skal trives. Brudd på retningslinjene kan føre til konsekvenser avhengig av alvorlighetsgrad, i verste fall utestengelse. ' +
        '**Offisielle medlemmer** av NTNUI E-sport kan ikke bli utestengt, og vil bli referert til **LU** for oppfølging ved gjentakende brudd av retningslinjene. ' +
        'LU står for lovutvalget og er det lovrådgivende organet i NTNUI. NTNUI E-sport sin Discord-server er et område underlagt NTNUI, og alle i serveren er derfor påkrevd å følge NTNUI sine lover og regler.',
    },
    {
      title: '📨 Varsling',
      text:
        'Hvis du opplever brudd på disse reglene, ta kontakt med en fra {board} enten privat eller gjennom vår egen ticket-bot i {support}. ' +
        'Dersom et offisielt medlem ønsker å kontakte LU direkte, kan dette gjøres ved å sende e-post til **varsling@ntnui.no**.',
    },
  ],
};

const english = {
  title: '📜 Guidelines',
  rules: [
    'Comply with Norwegian law.',
    'No spamming.',
    'No use of NTNUI in usernames or titles, unless it refers to a team name.',
    `No sexual harassment or unwanted sexual attention. Referring to [NIF's definition of sexual harassment and abuse](${NIF_URL}).`,
    'No racism, transphobia, homophobia, antisemitism, discrimination, or other hate speech.',
    'No personal attacks, sharing of personal information, or stalking.',
    'No sharing of sexual or otherwise disturbing content. *(Examples: bullying, gore, unnecessary cruelty, joking about serious topics such as rape or suicide.)*',
    'No advertising or promotion without an agreement with {board}. This also applies to personal surveys.',
    'No selling without an agreement with {board}.',
  ],
  sections: [
    {
      title: '⚖️ Consequences',
      text:
        'These guidelines are general rules to ensure that everyone feels comfortable. Violations may result in consequences depending on the severity, in the worst case a ban. ' +
        '**Official members** of NTNUI E-sport cannot be banned, and will instead be referred to the **LU** for follow-up in the event of repeated violations. ' +
        'LU stands for *lovutvalget* and is NTNUI\'s advisory body on rules and regulations. The NTNUI E-sport Discord server is an area under NTNUI, and everyone on the server is therefore required to follow NTNUI\'s rules and regulations.',
    },
    {
      title: '📨 Reporting',
      text:
        'If you experience violations of these rules, contact a member of {board} either privately or through our ticket bot in {support}. ' +
        'If an official member wishes to contact the LU directly, this can be done by emailing **varsling@ntnui.no**.',
    },
  ],
};

module.exports = { norwegian, english, NIF_URL, linkLabel: 'Seksuell trakassering og overgrep (NIF)' };
