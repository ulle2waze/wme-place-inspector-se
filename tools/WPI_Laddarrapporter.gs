// WPI – Charger reports
// Tar emot rapporter om fel laddare från WME Place Inspector SE och lägger dem som rader i fliken
// Reports. Webbappen kan bara lägga till rader. Den visar aldrig arkets innehåll.
// Arket är på engelska: rubriker, status (New, Reported, Fixed) och värden som WPI skickar på
// svenska (skapare, kontakttyp) översätts här. Felbeskeden till WPI är på svenska.
//
// Installation: öppna arket → Tillägg → Apps Script, ersätt koden med den här och spara.
// Distribuera → Ny distribution → Webbapp, Kör som: Jag, Vem har åtkomst: Alla.
// Kopiera webbappens adress (slutar på /exec).

/** @OnlyCurrentDoc */
// Raden ovan begränsar skriptets behörighet till det här arket.

const SHEET_NAME = 'Reports';
const MAX_PER_REPORTER_PER_DAY = 30;
const MAX_PER_DAY = 300;
const OPEN_STATUSES = ['New', 'Reported'];
const ORIGINS = { 'Waze feed': 'Waze feed', 'Redigerare': 'Editor', 'Okänd': 'Unknown' };
// Kolumner: Time, Reporter, Place, Place ID, WME link, Address, Network, Created by,
// Chargers in WME, Correction, Source, Comment, Status
const COLUMNS = 13;

function doGet() {
  return json_({ ok: true, service: 'wpi-charger-reports', version: 1 });
}

function doPost(e) {
  let report;
  try {
    report = JSON.parse((e && e.postData && e.postData.contents) || '');
  } catch (err) {
    return json_({ ok: false, error: 'Rapporten var inte giltig JSON.' });
  }
  const problem = validate_(report);
  if (problem) return json_({ ok: false, error: problem });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return json_({ ok: false, error: 'Arket är upptaget. Försök igen om en stund.' });
  try {
    const quota = quota_(report.reporter);
    if (quota.error) return json_({ ok: false, error: quota.error });

    const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAME);
    if (!sheet) return json_({ ok: false, error: 'Fliken ' + SHEET_NAME + ' saknas i arket.' });

    const openRow = findOpenReport_(sheet, report.placeId);
    if (openRow) {
      return json_({ ok: false, duplicate: true, row: openRow,
        error: 'Det finns redan en öppen rapport för platsen (rad ' + openRow + ').' });
    }

    const env = ['row', 'usa', 'il'].indexOf(report.env) >= 0 ? report.env : 'row';
    const link = 'https://www.waze.com/editor?env=' + env + '&venues=' + report.placeId;
    sheet.appendRow([
      new Date(),
      text_(report.reporter),
      text_(report.placeName),
      "'" + report.placeId,
      link,
      text_(report.address),
      text_(report.network),
      text_(ORIGINS[report.origin] || report.origin),
      text_(plugs_(report.wmeChargers)),
      text_(plugs_(report.correction)),
      (report.sources || []).join('\n'),
      text_(report.comment),
      'New'
    ]);
    const row = sheet.getLastRow();
    sheet.getRange(row, 1).setNumberFormat('yyyy-mm-dd hh:mm');
    linkSources_(sheet.getRange(row, 11), report.sources || []);
    quota.count();
    return json_({ ok: true, row: row });
  } finally {
    lock.releaseLock();
  }
}

function validate_(r) {
  if (!r || typeof r !== 'object') return 'Rapporten saknas.';
  if (r.v !== 1) return 'Okänd rapportversion.';
  if (!/^[A-Za-z0-9_.\-]{2,40}$/.test(String(r.reporter || ''))) return 'Rapportören saknas eller är ogiltig.';
  if (!/^\d{1,12}(\.\d{1,12}){0,2}$/.test(String(r.placeId || ''))) return 'Plats-ID är ogiltigt.';
  const limits = { placeName: 120, address: 200, network: 80, origin: 30, wmeChargers: 400, correction: 400, comment: 500 };
  for (const key in limits) {
    if (String(r[key] || '').length > limits[key]) return 'Fältet ' + key + ' är för långt.';
  }
  if (!String(r.correction || '').trim()) return 'Rättelsen saknas.';
  const sources = r.sources || [];
  if (!Array.isArray(sources) || sources.length > 5) return 'Högst fem källor.';
  for (const url of sources) {
    if (!/^https:\/\/[^\s]{4,300}$/.test(String(url))) return 'Källan måste vara en https-länk.';
  }
  if (!sources.length && !String(r.comment || '').trim()) return 'Ange en källa eller förklara i kommentaren.';
  return '';
}

// Räknar bara rapporter som faktiskt lades till.
function quota_(reporter) {
  const cache = CacheService.getScriptCache();
  const day = Utilities.formatDate(new Date(), 'Europe/Stockholm', 'yyyy-MM-dd');
  const userKey = 'u:' + day + ':' + String(reporter).toLowerCase();
  const allKey = 'all:' + day;
  const user = Number(cache.get(userKey) || 0);
  const all = Number(cache.get(allKey) || 0);
  if (user >= MAX_PER_REPORTER_PER_DAY) return { error: 'Högst ' + MAX_PER_REPORTER_PER_DAY + ' rapporter per redigerare och dag.' };
  if (all >= MAX_PER_DAY) return { error: 'Dagens gräns för rapporter är nådd. Försök igen i morgon.' };
  return {
    error: '',
    count: function () {
      cache.put(userKey, String(user + 1), 21600);
      cache.put(allKey, String(all + 1), 21600);
    }
  };
}

function findOpenReport_(sheet, placeId) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const values = sheet.getRange(2, 1, last - 1, COLUMNS).getDisplayValues();
  for (let i = values.length - 1; i >= 0; i--) {
    if (values[i][3] === String(placeId) && OPEN_STATUSES.indexOf(values[i][12]) >= 0) return i + 2;
  }
  return 0;
}

// Arket gör bara en ensam adress klickbar. Med flera källor, en per rad i cellen, får varje
// källa en egen länk.
function linkSources_(range, sources) {
  if (!sources.length) return;
  const builder = SpreadsheetApp.newRichTextValue().setText(sources.join('\n'));
  let start = 0;
  sources.forEach(function (url) {
    builder.setLinkUrl(start, start + url.length, url);
    start += url.length + 1;
  });
  range.setRichTextValue(builder.build());
}

// Kontakttyper med svenska namn från WPI, till exempel Typ 2 - Mennekes.
function plugs_(value) {
  return String(value == null ? '' : value).replace(/\bTyp (\d)/g, 'Type $1');
}

// Text som börjar med = + - @ skulle tolkas som formel i arket.
function text_(value) {
  const s = String(value == null ? '' : value).trim();
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
